// Préparation des photos hors du thread principal : décodage + pixels ≈ 0,3 à
// 1,5 s sur téléphone, soit un viseur figé si on le faisait dans la page.
import { decoderPhoto } from "./ocrDecodage";
import { preparerImage, type ImagePreparee } from "./ocrImage";

export type ReponsePreparation = { id: number } & ({ ok: true; prep: ImagePreparee | null } | { ok: false; message: string });

const port = self as unknown as { onmessage: ((e: MessageEvent<{ id: number; blob: Blob }>) => void) | null; postMessage(m: ReponsePreparation, t?: Transferable[]): void };

port.onmessage = async ({ data: { id, blob } }) => {
  try {
    const { data, width, height } = await decoderPhoto(blob);
    const prep = preparerImage(data, width, height);
    port.postMessage({ id, ok: true, prep }, prep ? [prep.pgm.buffer as ArrayBuffer] : []);
  } catch (e) {
    port.postMessage({ id, ok: false, message: String(e) });
  }
};
