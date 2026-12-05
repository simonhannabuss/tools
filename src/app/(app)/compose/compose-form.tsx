"use client";

import { useRef, useState, useTransition } from "react";
import { createPost } from "./actions";
import { withBase } from "@/lib/base-path";

export type PlatformOption = {
  id: string;
  name: string;
  mode: "api" | "assisted";
  video: boolean;
  text: boolean;
  description: string;
};

type Uploaded = { id: string; originalName: string; sizeBytes: number; durationSec: number | null; width: number | null; height: number | null };

// Default "posting from" location for the astrology lane; replaced by the browser's location if you allow it.
const DEFAULT_PLACE = { name: "Madrid, Spain", lat: 40.4168, lng: -3.7038 };

export function ComposeForm({ platforms }: { platforms: PlatformOption[] }) {
  const [kind, setKind] = useState<"video" | "text">("video");
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [when, setWhen] = useState("");
  const [place, setPlace] = useState(DEFAULT_PLACE);
  const [pending, start] = useTransition();
  // Thumbnail: none (platform default), a frame from the video, or your own image
  const [thumbMode, setThumbMode] = useState<"none" | "frame" | "image">("none");
  const [frameAt, setFrameAt] = useState(1);
  const [previewAt, setPreviewAt] = useState(1);
  const [thumbImage, setThumbImage] = useState<Uploaded | null>(null);
  const [thumbProgress, setThumbProgress] = useState<number | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const available = platforms.filter((p) => (kind === "video" ? p.video : p.text));

  function upload(file: File) {
    sendFile(file, setProgress, (res) => {
      setUploaded(res);
      setThumbMode("none");
      setFrameAt(1);
      setPreviewAt(1);
    });
  }

  function uploadThumb(file: File) {
    if (!/^image\/(jpeg|png)$/.test(file.type)) return setError("Thumbnail must be a JPG or PNG image.");
    if (file.size > 2 * 1024 * 1024) setError("Heads up: YouTube only accepts thumbnails under 2 MB; this image is bigger.");
    sendFile(file, setThumbProgress, (res) => {
      setThumbImage(res);
      setThumbMode("image");
    });
  }

  function chooseFrame(t: number) {
    setFrameAt(t);
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => setPreviewAt(t), 250); // don't fetch a frame for every slider step
  }

  function sendFile(file: File, setPct: (n: number | null) => void, done: (res: Uploaded) => void) {
    setError(null);
    setPct(0);
    // XMLHttpRequest (not fetch) so we can show upload progress.
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", withBase("/api/upload"));
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-filename", encodeURIComponent(file.name));
    xhr.setRequestHeader("x-file-size", String(file.size)); // server rejects the upload if it doesn't match
    xhr.upload.onprogress = (e) => e.lengthComputable && setPct(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      setPct(null);
      const res = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 300) setError(res.error ?? "Upload failed");
      else done(res);
    };
    xhr.onerror = () => {
      setPct(null);
      setError("Upload failed — check your connection.");
    };
    xhr.send(file);
  }

  function pickMyLocation() {
    navigator.geolocation?.getCurrentPosition((pos) =>
      setPlace({ name: "Current location", lat: pos.coords.latitude, lng: pos.coords.longitude }),
    );
  }

  function submit(fd: FormData) {
    setError(null);
    fd.set("kind", kind);
    fd.set("mediaId", kind === "video" ? (uploaded?.id ?? "") : "");
    fd.set("scheduledFor", when ? new Date(when).toISOString() : "");
    fd.set("locationName", place.name);
    fd.set("latitude", String(place.lat));
    fd.set("longitude", String(place.lng));
    fd.set("thumbnailMode", kind === "video" && uploaded ? thumbMode : "none");
    fd.set("thumbnailAt", String(frameAt));
    fd.set("thumbnailMediaId", thumbMode === "image" ? (thumbImage?.id ?? "") : "");
    start(async () => {
      const res = await createPost(fd);
      if (res?.error) setError(res.error);
    });
  }

  return (
    <form action={submit}>
      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <button type="button" className={`btn ${kind === "video" ? "" : "secondary"}`} onClick={() => setKind("video")}>Short video</button>
        <button type="button" className={`btn ${kind === "text" ? "" : "secondary"}`} onClick={() => setKind("text")}>Text post</button>
      </div>
      {error && <div className="error">{error}</div>}

      <div className="grid2">
        <div>
          {kind === "video" && (
            <div className="card">
              <h2>Video</h2>
              <input type="file" accept="video/mp4,video/quicktime,video/webm" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              {progress !== null && <p className="muted">Uploading… {progress}%</p>}
              {uploaded && (
                <p className="muted">
                  ✓ {uploaded.originalName} · {(uploaded.sizeBytes / 1e6).toFixed(1)} MB
                  {uploaded.durationSec ? ` · ${uploaded.durationSec.toFixed(0)}s` : ""}
                  {uploaded.width ? ` · ${uploaded.width}×${uploaded.height}` : ""}
                </p>
              )}
            </div>
          )}
          {kind === "video" && uploaded && (
            <div className="card">
              <h2>Thumbnail</h2>
              <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                {(["none", "frame", "image"] as const).map((m) => (
                  <button key={m} type="button" className={`btn ${thumbMode === m ? "" : "secondary"}`} style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => setThumbMode(m)}>
                    {m === "none" ? "Platform default" : m === "frame" ? "Pick a frame" : "Upload image"}
                  </button>
                ))}
              </div>

              {thumbMode === "frame" && (
                <div>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={withBase(`/api/media/${uploaded.id}/frame?t=${previewAt}`)}
                    alt="Selected frame"
                    style={{ maxWidth: "100%", maxHeight: 360, borderRadius: 8, display: "block", background: "#0f172a" }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.floor((uploaded.durationSec ?? 1) * 10) / 10)}
                    step={0.1}
                    value={frameAt}
                    onChange={(e) => chooseFrame(Number(e.target.value))}
                    style={{ width: "100%", marginTop: 10 }}
                  />
                  <p className="muted">Frame at {frameAt.toFixed(1)}s — drag to choose. This frame is used on YouTube, Instagram and Facebook.</p>
                </div>
              )}

              {thumbMode === "image" && (
                <div>
                  <input type="file" accept="image/jpeg,image/png" onChange={(e) => e.target.files?.[0] && uploadThumb(e.target.files[0])} />
                  {thumbProgress !== null && <p className="muted">Uploading… {thumbProgress}%</p>}
                  {thumbImage && (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={withBase(`/api/media/${thumbImage.id}/file`)} alt="Thumbnail" style={{ maxWidth: "100%", maxHeight: 360, borderRadius: 8, display: "block", marginTop: 10 }} />
                      <p className="muted">
                        {(thumbImage.sizeBytes / 1e6).toFixed(1)} MB · YouTube needs under 2 MB (1280×720 ideal); Instagram and Facebook Reels look best vertical (9:16).
                      </p>
                    </>
                  )}
                </div>
              )}

              {thumbMode === "none" && <p className="muted">Each platform picks its own cover.</p>}
              <p className="muted">YouTube only accepts custom thumbnails once your channel is verified (youtube.com/verify).</p>
            </div>
          )}
          <div className="card">
            <h2>Details</h2>
            {kind === "video" && (
              <>
                <label htmlFor="title">Title</label>
                <input id="title" name="title" type="text" maxLength={100} />
              </>
            )}
            <label htmlFor="body">{kind === "video" ? "Description" : "Post"}</label>
            <textarea id="body" name="body" style={{ minHeight: kind === "text" ? 220 : 120 }} />
            <label htmlFor="tags">Tags</label>
            <input id="tags" name="tags" type="text" placeholder="#editing #contentcreator" />
          </div>
        </div>

        <div>
          <div className="card">
            <h2>Post to</h2>
            {available.map((p) => (
              <label key={p.id} className="row" style={{ margin: 0, fontWeight: 400 }}>
                <input type="checkbox" name="platforms" value={p.id} defaultChecked={p.mode === "api"} />
                <span className="grow">
                  <strong>{p.name}</strong>
                  <br />
                  <span className="muted">{p.description}</span>
                </span>
                <span className={`pill ${p.mode}`}>{p.mode === "api" ? "API" : "Assisted"}</span>
              </label>
            ))}
          </div>
          <div className="card">
            <h2>When to post</h2>
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            <p className="muted">Leave empty to post now. Best-time suggestions appear here once Insights has data.</p>
            <p className="muted">
              Posting from: {place.name}{" "}
              <button type="button" className="btn ghost" style={{ padding: "4px 8px", fontSize: 12 }} onClick={pickMyLocation}>
                Use my location
              </button>
            </p>
          </div>
          <button className="btn block" type="submit" disabled={pending || progress !== null}>
            {pending ? "Scheduling…" : when ? "Schedule post" : "Post now"}
          </button>
        </div>
      </div>
    </form>
  );
}
