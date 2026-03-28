"use client";

import { useState } from "react";

export default function HomePage() {
  const [videoUrl, setVideoUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const generateVideo = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/generate-video", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storyId:"5b63d337-9daa-4356-966b-2db92cd2edf4",
          video_service_url:"https://5000-firebase-video-service-1772694496743.cluster-fbfjltn375c6wqxlhoehbz44sk.cloudworkstations.dev/generate-video"
        }),
      });

      const data = await res.json();
      console.log(data)

      if (data.success) {
        setVideoUrl(data.videoUrl);
      } else {
        setError("Video generation failed");
      }
    } catch (err) {
      console.log(err);
      setError("An error occurred while generating the video");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-8 font-sans">
      <h1 className="text-4xl font-bold bg-gradient-to-r from-purple-600 to-indigo-600 bg-clip-text text-transparent mb-6">
        Remotion Video Generator
      </h1>

      <button
        onClick={generateVideo}
        disabled={loading}
        className="px-6 py-3 text-base font-medium text-white bg-gradient-to-r from-purple-600 to-indigo-600 rounded-lg shadow-md hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:translate-y-0 disabled:hover:shadow-md mt-4"
      >
        {loading ? "Generating..." : "Generate Video"}
      </button>

      {error && (
        <div className="bg-red-100 text-red-700 p-3 rounded-md border border-red-200 mt-4">
          {error}
        </div>
      )}

      {videoUrl && (
        <div className="mt-8 bg-gray-50 rounded-xl p-6 shadow-sm">
          <h3 className="text-xl font-semibold text-gray-800 mb-4">
            Generated Video:
          </h3>
          <video
            src={videoUrl}
            controls
            className="w-full max-w-2xl rounded-lg shadow-md"
          />
          <p className="mt-3 text-gray-600">
            Video URL:{" "}
            <a
              href={videoUrl}
              className="text-indigo-600 underline break-all"
              target="_blank"
              rel="noopener noreferrer"
            >
              {videoUrl}
            </a>
          </p>
        </div>
      )}
    </div>
  );
}