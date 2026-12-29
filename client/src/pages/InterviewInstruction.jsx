import React, { useState } from 'react';
import './InterviewInstruction.css';
import { FaBullseye, FaFileAlt, FaRobot, FaChartLine } from 'react-icons/fa';
import TopBar from './TopBar';
import { Link } from 'react-router-dom'
import { toast, ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { useNavigate } from 'react-router-dom';

function InterviewInstruction() {
    const [isChecked, setIsChecked] = useState(false);
    const navigate = useNavigate();

    const handleCheckboxChange = () => {
        setIsChecked(!isChecked);
    };
    const handleContinue = () => {
        if (isChecked) {
          navigate('/settingsDisplay');
        } else {
            toast.error('Please agree to the terms and conditions before proceeding.');
        }
      };
    return (
        <>
              <ToastContainer />
        <div className="flex instr-page">
        <div className="interview-process-container flex flex-col items-center justify-center"> 
         <div style={{ position: "fixed", top: 0, left: 0, width: "200px", zIndex: 1000 }}>
        <TopBar />
      </div>
      <div className="div-container">
        <h1 className="instr-title">INTERVIEW PROCESS</h1>
        </div>            
        <div className="section-container">
            <div className="section-box">
                        <div className="instr-icon-text">
                            <FaBullseye className="instr-icon" />
                            <h3>Stay Focused</h3>
                        </div>
                        <p>Keep your camera on and stay on the interview tab. A phone in view, switching tabs or leaving the window is recorded and shown in your report - you&apos;ll see a warning, and the interview carries on.</p>
                    </div>
                   
                    <div className="section-box">
                        <div className="instr-icon-text">
                            <FaFileAlt className="instr-icon" />
                            <h3>Two Rounds, 30 Minutes</h3>
                        </div>
                        <p>A Technical &amp; Project round and an HR round, 15 minutes each, with questions based on your resume. When a round&apos;s time is up it ends and the next one starts - finished rounds can&apos;t be reopened. Each question has its own answer timer, and you can ask the interviewer to repeat or explain a question.</p>
                    </div>
                   
                    <div className="section-box">
                        <div className="instr-icon-text">
                            <FaRobot className="instr-icon" />
                            <h3>AI-Powered Evaluation</h3>
                        </div>
                        <p>An AI interviewer listens to your answers and may ask follow-up questions. It won&apos;t tell you during the interview whether an answer was right - that comes in your report.</p>
                    </div>

                    <div className="section-box">
                        <div className="instr-icon-text">
                            <FaChartLine className="instr-icon" />
                            <h3>Receive Your Performance Report</h3>
                        </div>
                        <p>After the interview you get a detailed report: a score for each round, and for every question what was missing and what a strong answer covers. You can view it, print it or save it as a PDF.</p>
                    </div>

                    <div className="terms-section">
                        <input
                            type="checkbox"
                            id="termsCheckbox"
                            checked={isChecked}
                            onChange={handleCheckboxChange}
                        />
                        <label htmlFor="termsCheckbox" className="terms-label ml-2 cursor-pointer">
                            I agree to the terms and conditions
                        </label>
                        <button
                onClick={handleContinue}
                className={`mt-4 ml-10 inline-flex items-center rounded-md px-3 py-2 text-sm font-semibold shadow-sm ${
                  isChecked
                    ? 'bg-indigo-500 text-white hover:bg-indigo-600'
                    : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                }`}
              >
                Continue
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="ml-1.5 h-5 w-5"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M4.5 12h15m0 0l-6.75-6.75M19.5 12l-6.75 6.75"
                  />
                </svg>
              </button>
                    </div>
                </div>
            </div>
        </div>
        </>
    );
}

export default InterviewInstruction;