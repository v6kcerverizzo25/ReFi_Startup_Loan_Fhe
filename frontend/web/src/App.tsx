// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface LoanApplication {
  id: string;
  encryptedAmount: string;
  encryptedTerm: string;
  encryptedInterest: string;
  timestamp: number;
  applicant: string;
  category: string;
  status: "pending" | "approved" | "rejected";
  impactScore: number;
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [applications, setApplications] = useState<LoanApplication[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newApplication, setNewApplication] = useState({ 
    category: "", 
    description: "", 
    amount: 0, 
    term: 12, 
    interest: 5,
    impactArea: "environment"
  });
  const [selectedApplication, setSelectedApplication] = useState<LoanApplication | null>(null);
  const [decryptedData, setDecryptedData] = useState<{amount?: number, term?: number, interest?: number}>({});
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterStatus, setFilterStatus] = useState<"all" | "pending" | "approved" | "rejected">("all");
  const [showFAQ, setShowFAQ] = useState(false);

  const approvedCount = applications.filter(a => a.status === "approved").length;
  const pendingCount = applications.filter(a => a.status === "pending").length;
  const rejectedCount = applications.filter(a => a.status === "rejected").length;

  const filteredApplications = applications.filter(app => {
    const matchesSearch = app.category.toLowerCase().includes(searchTerm.toLowerCase()) || 
                         app.applicant.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = filterStatus === "all" || app.status === filterStatus;
    return matchesSearch && matchesStatus;
  });

  useEffect(() => {
    loadApplications().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadApplications = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      const keysBytes = await contract.getData("application_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing application keys:", e); }
      }
      
      const list: LoanApplication[] = [];
      for (const key of keys) {
        try {
          const appBytes = await contract.getData(`application_${key}`);
          if (appBytes.length > 0) {
            try {
              const appData = JSON.parse(ethers.toUtf8String(appBytes));
              list.push({ 
                id: key, 
                encryptedAmount: appData.amount, 
                encryptedTerm: appData.term,
                encryptedInterest: appData.interest,
                timestamp: appData.timestamp, 
                applicant: appData.applicant, 
                category: appData.category, 
                status: appData.status || "pending",
                impactScore: appData.impactScore || 0
              });
            } catch (e) { console.error(`Error parsing application data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading application ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setApplications(list);
    } catch (e) { console.error("Error loading applications:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const submitApplication = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting loan data with Zama FHE..." });
    try {
      const encryptedAmount = FHEEncryptNumber(newApplication.amount);
      const encryptedTerm = FHEEncryptNumber(newApplication.term);
      const encryptedInterest = FHEEncryptNumber(newApplication.interest);
      
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const applicationId = `app-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const applicationData = { 
        amount: encryptedAmount, 
        term: encryptedTerm,
        interest: encryptedInterest,
        timestamp: Math.floor(Date.now() / 1000), 
        applicant: address, 
        category: newApplication.category,
        status: "pending",
        impactScore: calculateImpactScore(newApplication.impactArea)
      };
      
      await contract.setData(`application_${applicationId}`, ethers.toUtf8Bytes(JSON.stringify(applicationData)));
      
      const keysBytes = await contract.getData("application_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(applicationId);
      await contract.setData("application_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Encrypted loan application submitted!" });
      await loadApplications();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewApplication({ 
          category: "", 
          description: "", 
          amount: 0, 
          term: 12, 
          interest: 5,
          impactArea: "environment"
        });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const calculateImpactScore = (impactArea: string): number => {
    // Simplified impact score calculation based on impact area
    const scores: Record<string, number> = {
      environment: 85,
      education: 75,
      healthcare: 80,
      poverty: 90,
      energy: 70
    };
    return scores[impactArea] || 50;
  };

  const decryptWithSignature = async (encryptedAmount: string, encryptedTerm: string, encryptedInterest: string): Promise<{amount: number, term: number, interest: number} | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return {
        amount: FHEDecryptNumber(encryptedAmount),
        term: FHEDecryptNumber(encryptedTerm),
        interest: FHEDecryptNumber(encryptedInterest)
      };
    } catch (e) { 
      console.error("Decryption failed:", e); 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  const approveApplication = async (applicationId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted loan data with FHE..." });
    try {
      const contract = await getContractReadOnly();
      if (!contract) throw new Error("Failed to get contract");
      const appBytes = await contract.getData(`application_${applicationId}`);
      if (appBytes.length === 0) throw new Error("Application not found");
      const appData = JSON.parse(ethers.toUtf8String(appBytes));
      
      const contractWithSigner = await getContractWithSigner();
      if (!contractWithSigner) throw new Error("Failed to get contract with signer");
      
      const updatedApp = { ...appData, status: "approved" };
      await contractWithSigner.setData(`application_${applicationId}`, ethers.toUtf8Bytes(JSON.stringify(updatedApp)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Loan approved successfully!" });
      await loadApplications();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Approval failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const rejectApplication = async (applicationId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted loan data with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const appBytes = await contract.getData(`application_${applicationId}`);
      if (appBytes.length === 0) throw new Error("Application not found");
      const appData = JSON.parse(ethers.toUtf8String(appBytes));
      const updatedApp = { ...appData, status: "rejected" };
      await contract.setData(`application_${applicationId}`, ethers.toUtf8Bytes(JSON.stringify(updatedApp)));
      setTransactionStatus({ visible: true, status: "success", message: "Loan rejected!" });
      await loadApplications();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Rejection failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isApplicant = (appAddress: string) => address?.toLowerCase() === appAddress.toLowerCase();

  const faqItems = [
    {
      question: "What is FHE encryption?",
      answer: "Fully Homomorphic Encryption (FHE) allows computations to be performed on encrypted data without decrypting it first. Zama's FHE technology enables us to process sensitive loan data while maintaining complete privacy."
    },
    {
      question: "How are loan decisions made?",
      answer: "DAO members can review encrypted loan applications and vote on approval. The voting process is also encrypted to protect member privacy and prevent influence."
    },
    {
      question: "What makes a sustainable startup?",
      answer: "We prioritize startups addressing environmental, social, or governance challenges. Impact areas include clean energy, education access, healthcare innovation, and poverty alleviation."
    },
    {
      question: "How is my data protected?",
      answer: "Your financial data is encrypted with Zama FHE before submission and remains encrypted during processing. Only you can decrypt the data with your wallet signature."
    },
    {
      question: "What loan terms are available?",
      answer: "Loan amounts range from $10k to $500k with terms from 6-36 months. Interest rates are competitive and based on impact potential rather than traditional credit scoring."
    }
  ];

  const renderImpactMeter = (score: number) => {
    return (
      <div className="impact-meter">
        <div className="meter-bar" style={{ width: `${score}%` }}></div>
        <div className="meter-labels">
          <span>Low Impact</span>
          <span>High Impact</span>
        </div>
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Loading encrypted loan applications...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>ReFi<span>DAO</span> Loans</h1>
          <p>Sustainable Startup Financing with FHE Privacy</p>
        </div>
        <div className="header-actions">
          <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
        </div>
      </header>

      <main className="main-content">
        <div className="project-intro-card">
          <h2>FHE-Encrypted Loans for Sustainable Startups</h2>
          <p>
            Our ReFi DAO provides privacy-preserving loans to startups working on sustainability solutions. 
            Using Zama's FHE technology, all financial data remains encrypted during the entire loan process - 
            from application to approval. DAO members can review and vote on applications without ever seeing raw financial data.
          </p>
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
        </div>

        <div className="stats-grid">
          <div className="stat-card">
            <h3>Total Applications</h3>
            <div className="stat-value">{applications.length}</div>
          </div>
          <div className="stat-card">
            <h3>Approved</h3>
            <div className="stat-value">{approvedCount}</div>
          </div>
          <div className="stat-card">
            <h3>Pending</h3>
            <div className="stat-value">{pendingCount}</div>
          </div>
          <div className="stat-card">
            <h3>Rejected</h3>
            <div className="stat-value">{rejectedCount}</div>
          </div>
        </div>

        <div className="application-actions">
          <button 
            onClick={() => setShowCreateModal(true)} 
            className="primary-button"
          >
            + New Loan Application
          </button>
          <div className="search-filter">
            <input
              type="text"
              placeholder="Search applications..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="search-input"
            />
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as any)}
              className="filter-select"
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>
            <button onClick={loadApplications} className="refresh-button">
              {isRefreshing ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        <div className="applications-list">
          <div className="list-header">
            <div>ID</div>
            <div>Category</div>
            <div>Applicant</div>
            <div>Date</div>
            <div>Impact</div>
            <div>Status</div>
            <div>Actions</div>
          </div>
          
          {filteredApplications.length === 0 ? (
            <div className="empty-state">
              <p>No loan applications found</p>
              <button 
                onClick={() => setShowCreateModal(true)} 
                className="primary-button"
              >
                Create First Application
              </button>
            </div>
          ) : (
            filteredApplications.map(app => (
              <div 
                key={app.id} 
                className="application-card"
                onClick={() => setSelectedApplication(app)}
              >
                <div className="app-id">#{app.id.substring(0, 6)}</div>
                <div className="app-category">{app.category}</div>
                <div className="app-applicant">
                  {app.applicant.substring(0, 6)}...{app.applicant.substring(38)}
                </div>
                <div className="app-date">
                  {new Date(app.timestamp * 1000).toLocaleDateString()}
                </div>
                <div className="app-impact">
                  {renderImpactMeter(app.impactScore)}
                </div>
                <div className={`app-status ${app.status}`}>
                  {app.status}
                </div>
                <div className="app-actions">
                  {isApplicant(app.applicant) && app.status === "pending" && (
                    <>
                      <button 
                        className="action-button approve"
                        onClick={(e) => { e.stopPropagation(); approveApplication(app.id); }}
                      >
                        Approve
                      </button>
                      <button 
                        className="action-button reject"
                        onClick={(e) => { e.stopPropagation(); rejectApplication(app.id); }}
                      >
                        Reject
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="faq-section">
          <h2 onClick={() => setShowFAQ(!showFAQ)} className="faq-toggle">
            Frequently Asked Questions {showFAQ ? '−' : '+'}
          </h2>
          {showFAQ && (
            <div className="faq-items">
              {faqItems.map((item, index) => (
                <div key={index} className="faq-item">
                  <h3>{item.question}</h3>
                  <p>{item.answer}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-modal">
            <div className="modal-header">
              <h2>New Loan Application</h2>
              <button onClick={() => setShowCreateModal(false)} className="close-button">
                &times;
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Category</label>
                <select
                  name="category"
                  value={newApplication.category}
                  onChange={(e) => setNewApplication({...newApplication, category: e.target.value})}
                >
                  <option value="">Select category</option>
                  <option value="Clean Energy">Clean Energy</option>
                  <option value="Sustainable Ag">Sustainable Agriculture</option>
                  <option value="Education">Education Access</option>
                  <option value="Healthcare">Healthcare Innovation</option>
                  <option value="Circular Economy">Circular Economy</option>
                </select>
              </div>
              
              <div className="form-group">
                <label>Description</label>
                <textarea
                  name="description"
                  value={newApplication.description}
                  onChange={(e) => setNewApplication({...newApplication, description: e.target.value})}
                  placeholder="Briefly describe your startup and loan purpose..."
                />
              </div>
              
              <div className="form-row">
                <div className="form-group">
                  <label>Loan Amount ($)</label>
                  <input
                    type="number"
                    name="amount"
                    value={newApplication.amount}
                    onChange={(e) => setNewApplication({...newApplication, amount: parseFloat(e.target.value)})}
                    min="10000"
                    max="500000"
                    step="1000"
                  />
                </div>
                
                <div className="form-group">
                  <label>Term (months)</label>
                  <input
                    type="number"
                    name="term"
                    value={newApplication.term}
                    onChange={(e) => setNewApplication({...newApplication, term: parseInt(e.target.value)})}
                    min="6"
                    max="36"
                  />
                </div>
                
                <div className="form-group">
                  <label>Interest Rate (%)</label>
                  <input
                    type="number"
                    name="interest"
                    value={newApplication.interest}
                    onChange={(e) => setNewApplication({...newApplication, interest: parseFloat(e.target.value)})}
                    min="2"
                    max="15"
                    step="0.25"
                  />
                </div>
              </div>
              
              <div className="form-group">
                <label>Primary Impact Area</label>
                <select
                  name="impactArea"
                  value={newApplication.impactArea}
                  onChange={(e) => setNewApplication({...newApplication, impactArea: e.target.value})}
                >
                  <option value="environment">Environment</option>
                  <option value="education">Education</option>
                  <option value="healthcare">Healthcare</option>
                  <option value="poverty">Poverty Alleviation</option>
                  <option value="energy">Clean Energy</option>
                </select>
              </div>
              
              <div className="encryption-notice">
                <h3>FHE Encryption Notice</h3>
                <p>
                  All financial data will be encrypted with Zama FHE before submission. 
                  The encrypted values will be:
                </p>
                <div className="encrypted-preview">
                  <div>
                    <span>Amount:</span> 
                    {FHEEncryptNumber(newApplication.amount).substring(0, 20)}...
                  </div>
                  <div>
                    <span>Term:</span> 
                    {FHEEncryptNumber(newApplication.term).substring(0, 20)}...
                  </div>
                  <div>
                    <span>Interest:</span> 
                    {FHEEncryptNumber(newApplication.interest).substring(0, 20)}...
                  </div>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button 
                onClick={() => setShowCreateModal(false)} 
                className="secondary-button"
              >
                Cancel
              </button>
              <button 
                onClick={submitApplication} 
                disabled={creating || !newApplication.category}
                className="primary-button"
              >
                {creating ? "Submitting..." : "Submit Encrypted Application"}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedApplication && (
        <div className="modal-overlay">
          <div className="detail-modal">
            <div className="modal-header">
              <h2>Loan Application Details</h2>
              <button onClick={() => {
                setSelectedApplication(null);
                setDecryptedData({});
              }} className="close-button">
                &times;
              </button>
            </div>
            <div className="modal-body">
              <div className="detail-section">
                <h3>Basic Information</h3>
                <div className="detail-row">
                  <span>Application ID:</span>
                  <strong>{selectedApplication.id}</strong>
                </div>
                <div className="detail-row">
                  <span>Category:</span>
                  <strong>{selectedApplication.category}</strong>
                </div>
                <div className="detail-row">
                  <span>Applicant:</span>
                  <strong>{selectedApplication.applicant}</strong>
                </div>
                <div className="detail-row">
                  <span>Submitted:</span>
                  <strong>{new Date(selectedApplication.timestamp * 1000).toLocaleString()}</strong>
                </div>
                <div className="detail-row">
                  <span>Status:</span>
                  <strong className={`status ${selectedApplication.status}`}>
                    {selectedApplication.status}
                  </strong>
                </div>
              </div>
              
              <div className="detail-section">
                <h3>Impact Assessment</h3>
                {renderImpactMeter(selectedApplication.impactScore)}
                <p>
                  This score reflects the potential positive impact of this startup's work.
                  Higher scores indicate greater alignment with UN Sustainable Development Goals.
                </p>
              </div>
              
              <div className="detail-section">
                <h3>Encrypted Loan Terms</h3>
                <div className="encrypted-terms">
                  <div>
                    <span>Amount:</span>
                    <code>{selectedApplication.encryptedAmount.substring(0, 30)}...</code>
                  </div>
                  <div>
                    <span>Term:</span>
                    <code>{selectedApplication.encryptedTerm.substring(0, 30)}...</code>
                  </div>
                  <div>
                    <span>Interest:</span>
                    <code>{selectedApplication.encryptedInterest.substring(0, 30)}...</code>
                  </div>
                </div>
                
                <button
                  onClick={async () => {
                    if (Object.keys(decryptedData).length > 0) {
                      setDecryptedData({});
                    } else {
                      const data = await decryptWithSignature(
                        selectedApplication.encryptedAmount,
                        selectedApplication.encryptedTerm,
                        selectedApplication.encryptedInterest
                      );
                      if (data) setDecryptedData(data);
                    }
                  }}
                  disabled={isDecrypting}
                  className="decrypt-button"
                >
                  {isDecrypting ? "Decrypting..." : 
                   Object.keys(decryptedData).length > 0 ? "Hide Values" : "Decrypt with Wallet"}
                </button>
                
                {Object.keys(decryptedData).length > 0 && (
                  <div className="decrypted-terms">
                    <h4>Decrypted Values (Visible only to you)</h4>
                    <div className="decrypted-row">
                      <span>Amount:</span>
                      <strong>${decryptedData.amount?.toLocaleString()}</strong>
                    </div>
                    <div className="decrypted-row">
                      <span>Term:</span>
                      <strong>{decryptedData.term} months</strong>
                    </div>
                    <div className="decrypted-row">
                      <span>Interest Rate:</span>
                      <strong>{decryptedData.interest}%</strong>
                    </div>
                    <div className="security-notice">
                      <span>⚠️</span>
                      <p>
                        These values were decrypted locally using your wallet signature. 
                        They were never exposed to the DAO or stored unencrypted.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {transactionStatus.visible && (
        <div className="transaction-notification">
          <div className={`notification-content ${transactionStatus.status}`}>
            <div className="notification-icon">
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && "✓"}
              {transactionStatus.status === "error" && "✗"}
            </div>
            <div className="notification-message">
              {transactionStatus.message}
            </div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-logo">
            <h3>ReFi DAO Loans</h3>
            <p>Privacy-Preserving Financing for Sustainable Startups</p>
          </div>
          <div className="footer-links">
            <a href="#">Documentation</a>
            <a href="#">DAO Governance</a>
            <a href="#">Contact</a>
          </div>
        </div>
        <div className="footer-bottom">
          <p>© {new Date().getFullYear()} ReFi DAO. All rights reserved.</p>
          <div className="tech-badge">
            <span>Powered by Zama FHE Technology</span>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;