import { NextResponse } from "next/server";
import { supabase } from "@/app/lib/db/supabase";
import { getAudioDurationInSeconds } from "@/app/lib/utils/getAudioDurationInSeconds";
import fs from "fs";
import path from "path";
import axios from "axios";
import { getSlideConfiguration } from "@/app/lib/utils/getSlideConfiguration";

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
        { status: 500 },
      );
    }

    if (!story) {
      return NextResponse.json(
        { success: false, error: "Story not found" },
        { status: 404 },
      );
    }

    if (!story.script_generated) {
      return NextResponse.json(
        { success: false, error: "Script not generated" },
        { status: 404 },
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
        { status: 500 },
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
        { status: 500 },
      );
    }

    // ── Parse all scenes ─────────────────────────────────────────────────────
    const generated_script = JSON.parse(story.generated_script);
    const allScenes = generated_script.scenes;

    console.log(`Processing ${allScenes.length} scenes sequentially...`);

    const sceneResults = [];

    // ── Loop through every scene sequentially ────────────────────────────────
    for (let i = 0; i < allScenes.length; i++) {
      const scene = { ...allScenes[i] };
      delete scene.duration;

      console.log(`\n── Processing scene ${scene.sceneNumber} (${i + 1}/${allScenes.length}) ──`);

      // ── Find audio for this scene ──────────────────────────────────────────
      const scene_audio = story_audio.find(
        (audio) => audio.scene_number === scene.sceneNumber,
      );

      if (!scene_audio) {
        console.error(`Audio not found for scene ${scene.sceneNumber}, skipping...`);
        sceneResults.push({
          sceneNumber: scene.sceneNumber,
          success: false,
          error: `Audio not found for scene ${scene.sceneNumber}`,
        });
        continue;
      }

      // ── Find images for this scene ─────────────────────────────────────────
      const scene_images = story_images.filter(
        (image) => image.scene_number === scene.sceneNumber,
      );

      // ── Download audio to get accurate duration ────────────────────────────
      const scene_audio_url = scene_audio.audio_url;
      const scene_audio_file_name =
        storyId + "_" + scene.sceneNumber + scene_audio.audio_format;
      const scene_audio_file_path = path.join(
        temp_audio_download_path,
        scene_audio_file_name,
      );

      const audio_download_response = await fetch(scene_audio_url);
      const buffer = Buffer.from(await audio_download_response.arrayBuffer());
      fs.writeFileSync(scene_audio_file_path, buffer);
      console.log(`Scene ${scene.sceneNumber}: audio downloaded`);

      const audio_length = await getAudioDurationInSeconds(scene_audio_file_path);
      console.log(`Scene ${scene.sceneNumber}: audio duration = ${audio_length}s`);

      // ── Generate subtitles via Whisper ─────────────────────────────────────
      const subtitleGenUrl =
        "https://me-chimaobi--whisper-api-optimized-whisperservice-transcribe.modal.run";

      const transcription_response = await axios.post(subtitleGenUrl, {
        url: scene_audio_url,
      });

      if (
        !transcription_response.data.ass ||
        transcription_response.data.ass.length === 0
      ) {
        console.warn(`Scene ${scene.sceneNumber}: No ASS subtitle content retrieved from Whisper`);
      }

      const assContent = transcription_response.data.ass ?? "";

      if (assContent == null || assContent == "") {
        console.log(`Scene ${scene.sceneNumber}: Invalid ass content`);
      }

      console.log(`Scene ${scene.sceneNumber}: subtitles generated`);

      // ── Build slide payload and get configuration from AI ──────────────────
      const slide_payload = {
        scene,
        scene_number: scene.sceneNumber,
        scene_images,
        scene_audio_url,
        scene_audio_duration: audio_length,
        ass_content: assContent,
      };

      let result = await getSlideConfiguration(slide_payload);
      let { slides, audioUrl, assContent: subtitles, audioDuration } = result;

      if (!slides || slides.length === 0) {
        console.error(`Scene ${scene.sceneNumber}: No slides generated by AI, skipping...`);
        sceneResults.push({
          sceneNumber: scene.sceneNumber,
          success: false,
          error: "No slides generated by AI",
        });
        continue;
      }

      let slides_has_zero_duration = slides.some((slide) => slide.duration === 0);

      if (slides_has_zero_duration) {
        let new_slide_length = audioDuration / slides.length;
        slides = slides.map((slide) => ({
          ...slide,
          duration: new_slide_length,
        }));
      }

      const scene_frame_upload_destination = `generated/video-frames/${safeTitle}/scenes/${scene.sceneNumber}.mp4`;

      // ── Send to Remotion video service ─────────────────────────────────────
      console.log(`Scene ${scene.sceneNumber}: sending to Remotion...`);

      const videoServiceResponse = await axios.post(
        "https://5000-firebase-video-service-1772694496743.cluster-fbfjltn375c6wqxlhoehbz44sk.cloudworkstations.dev/generate-video",
        {
          scene_frame_upload_destination,
          slides,
          audioUrl,
          assContent: subtitles,
          audioDuration,
          backgroundColor: "black",
          fps: 30,
        },
        { timeout: 180000 }, // 3 minutes
      );

      const data = videoServiceResponse.data;

      if (data.success) {
        // ── Store result to Supabase ───────────────────────────────────────
        const { error: insertError } = await supabase
          .from("story_video_frames")
          .upsert(
            {
              story_id: storyId,
              scene_number: scene.sceneNumber,
              frame_video_url: data.videoUrl,
              frame_upload_path: scene_frame_upload_destination,
            },
            {
              onConflict: "story_id,scene_number",
            },
          );

        if (insertError) {
          console.error(`Scene ${scene.sceneNumber}: DB insert failed:`, insertError);
          throw insertError;
        }

        console.log(`Scene ${scene.sceneNumber}: ✓ complete — ${data.videoUrl}`);

        sceneResults.push({
          sceneNumber: scene.sceneNumber,
          success: true,
          videoUrl: data.videoUrl,
        });
      } else {
        console.error(`Scene ${scene.sceneNumber}: Remotion returned failure`);
        sceneResults.push({
          sceneNumber: scene.sceneNumber,
          success: false,
          error: "Remotion video generation failed",
        });
      }

      // ── Clean up temp audio file ───────────────────────────────────────────
      try {
        fs.unlinkSync(scene_audio_file_path);
      } catch (cleanupErr) {
        console.warn(`Scene ${scene.sceneNumber}: failed to clean up temp audio`, cleanupErr);
      }
    }

    // ── Summary ──────────────────────────────────────────────────────────────
    const successCount = sceneResults.filter((r) => r.success).length;
    const failedScenes = sceneResults.filter((r) => !r.success);

    console.log(`\n── All scenes processed: ${successCount}/${allScenes.length} succeeded ──`);

    return NextResponse.json({
      success: true,
      totalScenes: allScenes.length,
      successCount,
      failedCount: failedScenes.length,
      scenes: sceneResults,
    });

  } catch (error) {
    console.error("Error in API route:", error);
    return NextResponse.json(
      { success: false, error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
