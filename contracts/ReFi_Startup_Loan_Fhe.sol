pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";


contract ReFiStartupLoanFhe is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public providers;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    mapping(uint256 => bool) public batchClosed;
    mapping(uint256 => uint256) public batchTotalEncryptedScore;
    mapping(uint256 => uint256) public batchApplicationCount;

    struct LoanApplication {
        euint32 encryptedScore;
        euint32 encryptedImpactFactor;
        euint32 encryptedFinancialHealth;
        euint32 encryptedInnovationScore;
        euint32 encryptedRiskFactor;
        euint32 encryptedLoanAmountRequested;
        euint32 encryptedFinalApprovalScore;
    }
    mapping(uint256 => mapping(uint256 => LoanApplication)) public batchApplications;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event PauseToggled(bool indexed paused);
    event CooldownSecondsSet(uint256 indexed oldCooldown, uint256 indexed newCooldown);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event LoanApplicationSubmitted(address indexed applicant, uint256 indexed batchId, uint256 applicationIndex);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256 finalApprovalScore);

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosedOrInvalid();
    error InvalidBatchId();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidProof();
    error ApplicationNotFound();
    error BatchNotClosed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!providers[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier checkSubmissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier checkDecryptionCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        providers[msg.sender] = true;
        cooldownSeconds = 60; 
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        providers[provider] = true;
        emit ProviderAdded(provider);
    }

    function removeProvider(address provider) external onlyOwner {
        providers[provider] = false;
        emit ProviderRemoved(provider);
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PauseToggled(_paused);
    }

    function setCooldownSeconds(uint256 _cooldownSeconds) external onlyOwner {
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = _cooldownSeconds;
        emit CooldownSecondsSet(oldCooldown, _cooldownSeconds);
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        batchClosed[currentBatchId] = false;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 batchId) external onlyOwner {
        if (batchId == 0 || batchId > currentBatchId || batchClosed[batchId]) revert InvalidBatchId();
        batchClosed[batchId] = true;
        emit BatchClosed(batchId);
    }

    function submitLoanApplication(
        euint32 encryptedScore,
        euint32 encryptedImpactFactor,
        euint32 encryptedFinancialHealth,
        euint32 encryptedInnovationScore,
        euint32 encryptedRiskFactor,
        euint32 encryptedLoanAmountRequested
    ) external onlyProvider whenNotPaused checkSubmissionCooldown {
        if (currentBatchId == 0 || batchClosed[currentBatchId]) revert BatchClosedOrInvalid();

        lastSubmissionTime[msg.sender] = block.timestamp;

        uint256 applicationIndex = batchApplicationCount[currentBatchId] + 1;
        LoanApplication storage app = batchApplications[currentBatchId][applicationIndex];

        app.encryptedScore = encryptedScore;
        app.encryptedImpactFactor = encryptedImpactFactor;
        app.encryptedFinancialHealth = encryptedFinancialHealth;
        app.encryptedInnovationScore = encryptedInnovationScore;
        app.encryptedRiskFactor = encryptedRiskFactor;
        app.encryptedLoanAmountRequested = encryptedLoanAmountRequested;

        euint32 memory finalScore = _calculateFinalApprovalScore(
            encryptedScore,
            encryptedImpactFactor,
            encryptedFinancialHealth,
            encryptedInnovationScore,
            encryptedRiskFactor
        );
        app.encryptedFinalApprovalScore = finalScore;

        batchTotalEncryptedScore[currentBatchId] = batchTotalEncryptedScore[currentBatchId].add(finalScore);
        batchApplicationCount[currentBatchId] = applicationIndex;

        emit LoanApplicationSubmitted(msg.sender, currentBatchId, applicationIndex);
    }

    function requestBatchApproval(uint256 batchId) external onlyOwner whenNotPaused checkDecryptionCooldown {
        if (batchId == 0 || batchId > currentBatchId || !batchClosed[batchId]) revert BatchNotClosed();
        if (batchApplicationCount[batchId] == 0) revert ApplicationNotFound();

        lastDecryptionRequestTime[msg.sender] = block.timestamp;

        euint32 memory averageApprovalScore = batchTotalEncryptedScore[batchId].div(
            FHE.asEuint32(batchApplicationCount[batchId])
        );

        bytes32[] memory cts = new bytes32[](1);
        cts[0] = averageApprovalScore.toBytes32();

        bytes32 stateHash = _hashCiphertexts(cts);
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);

        decryptionContexts[requestId] = DecryptionContext({ batchId: batchId, stateHash: stateHash, processed: false });
        emit DecryptionRequested(requestId, batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();

        DecryptionContext memory ctx = decryptionContexts[requestId];
        bytes32[] memory cts = new bytes32[](1);

        uint256 batchId = ctx.batchId;
        euint32 memory currentAverageScore = batchTotalEncryptedScore[batchId].div(
            FHE.asEuint32(batchApplicationCount[batchId])
        );
        cts[0] = currentAverageScore.toBytes32();
        
        bytes32 currentHash = _hashCiphertexts(cts);

        if (currentHash != ctx.stateHash) {
            revert StateMismatch();
        }

        if (!FHE.checkSignatures(requestId, cleartexts, proof)) {
            revert InvalidProof();
        }

        uint256 finalApprovalScore = abi.decode(cleartexts, (uint256));

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, finalApprovalScore);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _calculateFinalApprovalScore(
        euint32 score,
        euint32 impact,
        euint32 financial,
        euint32 innovation,
        euint32 risk
    ) internal pure returns (euint32) {
        euint32 memory weightedScore = score.mul(FHE.asEuint32(3))
            .add(impact.mul(FHE.asEuint32(4)))
            .add(financial.mul(FHE.asEuint32(2)))
            .add(innovation.mul(FHE.asEuint32(3)));

        euint32 memory totalWeight = FHE.asEuint32(3 + 4 + 2 + 3); 
        euint32 memory baseScore = weightedScore.div(totalWeight);

        euint32 memory riskAdjustedScore = baseScore.sub(risk.mul(FHE.asEuint32(2))); 
        euint32 memory zero = FHE.asEuint32(0);
        ebool memory isNegative = riskAdjustedScore.le(zero);
        euint32 memory finalScore = euint32(isNegative).mul(zero).add(euint32(!isNegative).mul(riskAdjustedScore));

        return finalScore;
    }
}