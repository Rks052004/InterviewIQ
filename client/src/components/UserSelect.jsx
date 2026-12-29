import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import TopBar from "../pages/TopBar"
import success from "../assets/success.png";
import { toast, ToastContainer } from "react-toastify";
function UserSelect() {

  const [selected, setSelected] = useState("");
  const [customUser, setCustomUser] = useState(null);
  const [errorMessage, setErrorMessage] = useState(null);
  const navigate = useNavigate();
  // A reference photo is required: identity verification compares the camera
  // with it, so there is no continuing without one.
  const hasPhoto = Boolean(customUser?.picture);
  const goToVerification = () => {
    if (!hasPhoto) {
      setErrorMessage("Please upload your photo to continue.");
      toast.error("Please upload your photo to continue.");
      return;
    }
    navigate("/face", { state: { account: selected } });
  };

  const convertBase64 = (file) => {
    return new Promise((resolve, reject) => {
      const fileReader = new FileReader();
      fileReader.readAsDataURL(file);

      fileReader.onload = () => {
        resolve(fileReader.result);
      };

      fileReader.onerror = (error) => {
        reject(error);
      };
    });
  };

  return (
    <div className="min-h-screen w-full bg-gradient-to-b from-white to-blue-50">
      <TopBar />
      <ToastContainer />

      <div className="flex items-center justify-center min-h-screen pl-20 px-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-lg shadow-slate-200/60 p-8">
          <span className="inline-block text-xs font-bold uppercase tracking-wide text-blue-600 bg-blue-50 border border-blue-200 rounded-full px-3 py-1 mb-4">
            Step 2 of 3
          </span>
          <h1 className="text-2xl font-extrabold text-slate-900 mb-2">Add a Reference Photo</h1>
          <p className="text-sm text-slate-500 mb-6">
            We'll use this photo to verify it's really you on the next step, before every interview session.
          </p>

          {!customUser && (
            <div className="flex flex-col items-center justify-center w-full">
              <label
                htmlFor="dropzone-file"
                className="flex flex-col items-center justify-center w-full border-2 border-blue-200 border-dashed rounded-xl cursor-pointer bg-blue-50 hover:border-blue-400 hover:bg-blue-100 transition-colors"
              >
                <div className="flex flex-col items-center justify-center py-8">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={1.5}
                    stroke="currentColor"
                    className="w-8 h-8 text-blue-500 mb-3"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z"
                    />
                  </svg>
                  <p className="font-semibold mb-1 text-sm text-slate-700">
                    Click to upload your photo
                  </p>
                  <p className="text-xs text-slate-500">
                    PNG, JPG or JPEG
                  </p>
                </div>
                <input
                  id="dropzone-file"
                  type="file"
                  accept=".png, .jpg, .jpeg"
                  className="hidden"
                  onChange={async (e) => {
                    const files = e.target.files;
                    if (files == null || files.length == 0) {
                      setErrorMessage("No files wait for import.");
                      return;
                    }
                    let file = files[0];
                    let name = file.name;
                    let suffixArr = name.split("."),
                      suffix = suffixArr[suffixArr.length - 1];
                    if (
                      suffix != "png" &&
                      suffix != "jpg" &&
                      suffix != "jpeg"
                    ) {
                      setErrorMessage("Only support png jpg or jpeg files.");
                      toast.error("Invalid file format. Only PNG, JPG, or JPEG are supported.");
                      return;
                    }

                    const base64 = await convertBase64(file);

                    const user = {
                      id: "custom",
                      fullName: name,
                      type: "CUSTOM",
                      picture: base64,
                    };

                    setErrorMessage(null);
                    setCustomUser(user);
                    setSelected(user);
                    toast.success("Image uploaded successfully!"); // Success toast

                  }}
                />
              </label>
              {errorMessage && (
                <p className="text-red-500 text-xs mt-2">{errorMessage}</p>
              )}
            </div>
          )}
          {customUser && (
            <div className="flex flex-col items-center py-4">
              <img
                src={success}
                alt="success"
                className="w-16 h-16 mb-3"
              />
              <p className="text-sm font-semibold text-slate-700">Photo uploaded successfully</p>
              <img
                src={customUser.picture}
                alt="Your reference photo"
                className="mt-4 h-24 w-24 rounded-full object-cover border-4 border-white shadow-md"
              />
              <button
                type="button"
                onClick={() => {
                  setCustomUser(null);
                  setSelected("");
                }}
                className="mt-3 text-xs font-semibold text-blue-600 hover:underline"
              >
                Choose a different photo
              </button>
            </div>
          )}

          {!hasPhoto && (
            <p className="mt-6 text-xs text-slate-500 text-center" data-testid="photo-required">
              Upload your photo to continue.
            </p>
          )}
          <button
            type="button"
            onClick={goToVerification}
            disabled={!hasPhoto}
            aria-disabled={!hasPhoto}
            title={hasPhoto ? undefined : "Upload your photo first"}
            className={`${hasPhoto ? "mt-6 bg-blue-600 hover:bg-blue-700 cursor-pointer" : "mt-2 bg-slate-300 cursor-not-allowed"} flex items-center justify-center gap-1.5 w-full rounded-lg px-4 py-3 text-sm font-bold text-white shadow-sm transition-colors`}
          >
            Continue
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="h-5 w-5"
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
  );
}

export default UserSelect;
