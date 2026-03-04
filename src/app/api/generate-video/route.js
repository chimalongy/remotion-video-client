import { NextResponse } from "next/server";
import { supabase } from "@/app/lib/db/supabase";
import { getAudioDurationInSeconds } from "@/app/lib/utils/getAudioDurationInSeconds";
import fs from "fs";
import path from "path";
import axios from "axios";
import { getSlideConfiguration } from "@/app/lib/utils/getSlideConfiguration";
import { LambdaClient, InvokeCommand } from "@aws-sdk/client-lambda";

const lambdaClient = new LambdaClient({
  region: "us-east-1",
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const temp_audio_download_path = path.join(process.cwd(), "temp_audio_files");

export async function POST(request) {
  try {
    const body = await request.json();
    const { storyId } = body;

    console.log("THE STORY ID IS:");
    console.log(storyId);

    // Ensure temp folder exists
    if (!fs.existsSync(temp_audio_download_path)) {
      fs.mkdirSync(temp_audio_download_path, { recursive: true });
    }

    // ── Fetch story ──────────────────────────────────────────────────────────
    const { data: story, error: storyError } = await supabase
      .from("stories")
      .select("*")
      .eq("id", storyId)
      .single();

    if (storyError) {
      console.error("Supabase error:", storyError);
      return NextResponse.json(
        { success: false, error: storyError.message },
        { status: 500 }
      );
    }

    if (!story) {
      return NextResponse.json(
        { success: false, error: "Story not found" },
        { status: 404 }
      );
    }

    if (!story.script_generated) {
      return NextResponse.json(
        { success: false, error: "Script not generated" },
        { status: 404 }
      );
    }

    const safeTitle = story.title.replace(/[^a-z0-9]/gi, "_").toLowerCase();

    // ── Fetch audio ──────────────────────────────────────────────────────────
    const { data: story_audio, error: story_audio_error } = await supabase
      .from("story_audio")
      .select("audio_url, scene_number, audio_format")
      .eq("story_id", storyId);

    if (story_audio_error) {
      console.error("Supabase error:", story_audio_error);
      return NextResponse.json(
        { success: false, error: story_audio_error.message },
        { status: 500 }
      );
    }

    // ── Fetch images ─────────────────────────────────────────────────────────
    const { data: story_images, error: story_images_error } = await supabase
      .from("story_images")
      .select("image_url, scene_number, image_number")
      .eq("story_id", storyId);

    if (story_images_error) {
      console.error("Supabase error:", story_images_error);
      return NextResponse.json(
        { success: false, error: story_images_error.message },
        { status: 500 }
      );
    }

    // ── Build scene data ─────────────────────────────────────────────────────
    const generated_script = JSON.parse(story.generated_script);
    const scene1 = generated_script.scenes[0];

    const scene1_audio = story_audio.find(
      (audio) => audio.scene_number === scene1.sceneNumber
    );

    if (!scene1_audio) {
      return NextResponse.json(
        { success: false, error: "Audio not found for scene 1" },
        { status: 404 }
      );
    }

    const scene1_images = story_images.filter(
      (image) => image.scene_number === scene1.sceneNumber
    );

    // ── Download audio to get accurate duration ──────────────────────────────
    const scene1_audio_url = scene1_audio.audio_url;
    const scene_audio_file_name =
      storyId + "_" + scene1.sceneNumber + scene1_audio.audio_format;
    const scene_audio_file_path = path.join(
      temp_audio_download_path,
      scene_audio_file_name
    );

    const audio_download_response = await fetch(scene1_audio_url);
    const buffer = Buffer.from(await audio_download_response.arrayBuffer());
    fs.writeFileSync(scene_audio_file_path, buffer);

    const audio_length = await getAudioDurationInSeconds(scene_audio_file_path);

    // ── Generate subtitles via Whisper ───────────────────────────────────────
    const subtitleGenUrl =
      "https://me-chimaobi--whisper-api-optimized-whisperservice-transcribe.modal.run";

    const transcription_response = await axios.post(subtitleGenUrl, {
      url: scene1_audio_url,
    });

    if (
      !transcription_response.data.ass ||
      transcription_response.data.ass.length === 0
    ) {
      console.warn("No ASS subtitle content retrieved from Whisper");
    }

    const assContent = transcription_response.data.ass ?? "";

    // ── Build slide payload and get configuration from AI ────────────────────
    const slide_payload = {
      scene: scene1,
      scene_number: scene1.sceneNumber,
      scene_images: scene1_images,
      scene_audio_url: scene1_audio_url,
      scene_audio_duration: audio_length,
      ass_content: assContent,
    };

    const { slides, audioUrl, assContent: subtitles, audioDuration } =
      await getSlideConfiguration(slide_payload);

    console.log("Slides:", JSON.stringify(slides, null, 2));

    if (!slides || slides.length === 0) {
      return NextResponse.json(
        { success: false, error: "No slides generated by AI" },
        { status: 500 }
      );
    }

    const scene_frame_upload_destination = `generated/video-frames/${safeTitle}/scenes/${scene1.sceneNumber}.mp4`;

    // ── Invoke Lambda directly (no API Gateway timeout limit) ────────────────
    const command = new InvokeCommand({
      FunctionName: "video-generation-handler",
      Payload: Buffer.from(
        JSON.stringify({
          body: JSON.stringify({
            scene_frame_upload_destination,
            slides,
            audioUrl,
            assContent: subtitles,
            audioDuration,
            backgroundColor: "black",
            fps: 30,
          }),
        })
      ),
    });

    console.log("Invoking Lambda...");
    const lambdaResponse = await lambdaClient.send(command);

    const responsePayload = JSON.parse(
      Buffer.from(lambdaResponse.Payload).toString()
    );

    // Check for Lambda-level errors (e.g. crash, timeout)
    if (lambdaResponse.FunctionError) {
      console.error("Lambda function error:", responsePayload);
      return NextResponse.json(
        { success: false, error: responsePayload.errorMessage ?? "Lambda error" },
        { status: 500 }
      );
    }

    const data = JSON.parse(responsePayload.body);

    return NextResponse.json(data);
  } catch (error) {
    console.error("Error in API route:", error);
    return NextResponse.json(
      { success: false, error: error.message ?? "Internal Server Error" },
      { status: 500 }
    );
  }
}