import { Camera, MediaTypeSelection } from "@capacitor/camera";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { FilePicker } from "@capawesome/capacitor-file-picker";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { CapacitorAudioRecorder as recorder } from "@capgo/capacitor-audio-recorder";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { encodeSpeechWav } from "../../src/lib/speech-audio";
export const feedback = () => Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
export type Media = { url: string; name: string };
const limit = 5 * 1024 * 1024;
function base64(bytes: Uint8Array) {
  let value = "";
  for (let at = 0; at < bytes.length; at += 32768)
    value += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(value);
}
async function jpeg(url: string, frame = false): Promise<Media> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Image decoding is unavailable.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let encoded = canvas.toDataURL("image/jpeg", 0.84);
  while (frame && encoded.length > 1450000 && canvas.width > 320 && canvas.height > 320) {
    canvas.width = Math.floor(canvas.width * 0.8);
    canvas.height = Math.floor(canvas.height * 0.8);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    encoded = canvas.toDataURL("image/jpeg", 0.8);
  }
  if (encoded.length > (limit * 4) / 3) throw Error("This image is too large. Crop and retry.");
  return { url: encoded, name: "capture.jpg" };
}
export async function photograph(gallery: boolean, multiple = false): Promise<Media[]> {
  const opts = {
    quality: 88,
    targetWidth: 2000,
    targetHeight: 2000,
    correctOrientation: true,
    includeMetadata: false,
  };
  const result = gallery
    ? (
        await Camera.chooseFromGallery({
          ...opts,
          mediaType: MediaTypeSelection.Photo,
          allowMultipleSelection: multiple,
          limit: multiple ? 4 : 1,
        })
      ).results
    : [await Camera.takePhoto({ ...opts, saveToGallery: false, editable: "in-app" })];
  const out = [];
  for (const image of result) {
    const path = image.webPath || (image.uri && Capacitor.convertFileSrc(image.uri));
    if (path) out.push(await jpeg(path, multiple));
  }
  return out;
}
export async function pickDocument(): Promise<Media> {
  const { files } = await FilePicker.pickFiles({
    limit: 1,
    types: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
    readData: false,
  });
  const f = files[0];
  if (!f) throw Error("Selection cancelled.");
  if (f.size > limit) throw Error("Choose a document under 5 MB.");
  const file = f.blob ?? (f.path ? (await fetch(Capacitor.convertFileSrc(f.path))).blob() : null);
  if (!file) throw Error("Could not open that file.");
  const blob = await file;
  if (f.mimeType.startsWith("image/")) {
    const url = URL.createObjectURL(blob);
    try {
      return await jpeg(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (f.mimeType !== "application/pdf") throw Error("Choose a supported image or PDF.");
  return {
    url: "data:application/pdf;base64," + base64(new Uint8Array(await blob.arrayBuffer())),
    name: f.name,
  };
}
export async function beginSpeech() {
  const permission = await recorder.requestPermissions();
  if (permission.recordAudio !== "granted")
    throw Error("Enable Microphone for MatrixKeep in device settings to record.");
  await recorder.startRecording({ sampleRate: 16000, format: "m4a" });
  void feedback();
}
export const cancelSpeech = () => recorder.cancelRecording();
export async function endSpeech() {
  const result = await recorder.stopRecording();
  let audio: AudioContext | undefined;
  try {
    const blob =
      result.blob ??
      (result.uri ? await (await fetch(Capacitor.convertFileSrc(result.uri))).blob() : null);
    if (!blob) throw Error("No recording was captured.");
    audio = new AudioContext();
    const pcm = await audio.decodeAudioData(await blob.arrayBuffer());
    return base64(encodeSpeechWav(pcm.getChannelData(0), pcm.sampleRate));
  } finally {
    await audio?.close();
    if (result.uri) await Filesystem.deleteFile({ path: result.uri }).catch(() => {});
  }
}
const passportFiles = registerPlugin<{
  save(o: { name: string; type: string; data: string }): Promise<void>;
}>("PassportFiles");
export const hasAndroidFileSave = Capacitor.getPlatform() === "android";
export async function shareFile(name: string, data: string, binary = false, save = false) {
  if (save && hasAndroidFileSave) {
    const type = name.endsWith(".pdf")
      ? "application/pdf"
      : name.endsWith(".doc")
        ? "application/msword"
        : "text/html";
    await passportFiles.save({
      name,
      type,
      data: binary ? data : base64(new TextEncoder().encode(data)),
    });
    return;
  }
  const path = "passports/" + crypto.randomUUID() + "/" + name;
  const { uri } = await Filesystem.writeFile({
    path,
    directory: Directory.Cache,
    data,
    recursive: true,
    ...(binary ? {} : { encoding: Encoding.UTF8 }),
  });
  try {
    await Share.share({ title: "MatrixKeep Digital Passport", files: [uri] });
  } finally {
    window.setTimeout(() => {
      void Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {});
    }, 120000);
  }
}
