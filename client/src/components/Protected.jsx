import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import TopBar from "../pages/TopBar";

function Protected() {
  const [account, setAccount] = useState(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!localStorage.getItem("faceAuth")) {
      navigate("/login");
    }

    const { account } = JSON.parse(localStorage.getItem("faceAuth"));
    setAccount(account);
  }, []);

  if (!account) {
    return null;
  }

  return (
    <>
    <TopBar/>
    <div className="min-h-screen w-full bg-gradient-to-b from-white to-blue-50 pt-40 md:pt-52 pl-20">
      <div className="mx-auto max-w-2xl px-6 text-center">
        <div className="mx-auto mb-8 flex h-16 w-16 items-center justify-center rounded-full bg-green-100">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-8 h-8 text-green-600">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
          </svg>
        </div>
        <h2 className="text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl mb-3">
          Identity Verified
        </h2>
        <p className="text-slate-500 mb-10">You're all set. Let's move on to the coding assessment.</p>
        <div className="mb-10">
          <img
            className="mx-auto mb-8 object-cover h-40 w-40 rounded-full border-4 border-white shadow-lg shadow-blue-100"
            src={
              account?.type === "CUSTOM"
                ? account.picture
                : // : import.meta.env.DEV
                  // ? `/temp-accounts/${account.picture}`
                  // : `/react-face-auth/temp-accounts/${account.picture}`
                  `/temp-accounts/${account.picture}`
            }
            alt={account.fullName}
          />

          <div
            onClick={() => {
              localStorage.removeItem("faceAuth");
              navigate("/coding");
            }}
            className="flex gap-2 items-center w-fit mx-auto cursor-pointer z-10 py-3 px-7 rounded-full bg-blue-600 hover:bg-blue-700 transition-colors shadow-md"
          >
            <span className="text-white font-bold text-sm">Go To Coding Test</span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="white"
              className="w-5 h-5"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9"
              />
            </svg>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

export default Protected;