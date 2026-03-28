import { NextResponse } from "next/server";
import { generateScriptFrames } from "@/trigger/generate-script-frames";
import { tasks, configure } from "@trigger.dev/sdk/v3";

if (process.env.TRIGGER_SECRET_KEY) {
  configure({
    secretKey: process.env.TRIGGER_SECRET_KEY,
  });
}


export async function POST(request) {

  try {
    const body = await request.json();
    const { storyId, video_service_url } = body;
    console.log("REQUEST RECIVED")
    console.log (body)
    
    if (!storyId) {
      return NextResponse.json(
        { success: false, error: "storyId is required" },
        { status: 400 }
      );
    }

  
   const handle = await tasks.trigger("generate-script-frames", {
      storyId,
         video_service_url 
      
    });


    return NextResponse.json({
      success: true,
      message: "Frame generation task started",
      runId: handle.id,
    });
  } catch (error) {
    console.error("Error triggering task:", error);

    return NextResponse.json(
      { success: false, error: "Failed to trigger task" },
      { status: 500 }
    );
  }
} 