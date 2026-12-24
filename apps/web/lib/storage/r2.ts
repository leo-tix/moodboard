import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// Client S3 compatible Cloudflare R2
//
// R2_ENDPOINT (facultatif) remplace l'adresse Cloudflare par n'importe quel
// serveur S3 — sert aux tests de bout en bout en local. Absent en production.
// Un serveur local ne résout pas `<bucket>.localhost` : adressage par chemin.
const ENDPOINT = process.env.R2_ENDPOINT;
const r2 = new S3Client({
  region: "auto",
  endpoint: ENDPOINT || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  ...(ENDPOINT ? { forcePathStyle: true } : {}),
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});

const BUCKET = process.env.R2_BUCKET_NAME!;
const PUBLIC_URL = process.env.R2_PUBLIC_URL!;

// Upload un buffer vers R2
export async function uploadToR2(
  key: string,
  body: Buffer,
  contentType: string
): Promise<string> {
  await r2.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
  return `${PUBLIC_URL}/${key}`;
}

// Relit un objet de R2 (recadrage depuis l'original). Renvoie null si l'objet
// N'EXISTE PAS — à distinguer d'une panne passagère, qui lève.
export async function readFromR2(key: string): Promise<Buffer | null> {
  try {
    const res = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    if (!res.Body) return null;
    return Buffer.from(await res.Body.transformToByteArray());
  } catch (error) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.name === "NoSuchKey" || e?.name === "NotFound" || e?.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

// Supprime un objet de R2
export async function deleteFromR2(key: string): Promise<void> {
  await r2.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

// Génère une URL signée temporaire (pour les fichiers privés)
export async function getSignedR2Url(
  key: string,
  expiresIn = 3600
): Promise<string> {
  return getSignedUrl(
    r2,
    new GetObjectCommand({ Bucket: BUCKET, Key: key }),
    { expiresIn }
  );
}

// Construit l'URL publique d'un fichier
export function getPublicUrl(key: string): string {
  return `${PUBLIC_URL}/${key}`;
}

// Liste tous les objets R2 sous un préfixe (pagination automatique via
// ContinuationToken — un ListObjectsV2 ne renvoie que 1000 clés max par
// appel). Utilisé pour la réconciliation "fichiers orphelins" (voir
// lib/storage/orphanAudio.ts) : R2 n'a pas de notion de référence entrante,
// il faut donc comparer sa liste d'objets à ce que la base référence.
export async function listR2Keys(prefix: string): Promise<{ key: string; size: number }[]> {
  const out: { key: string; size: number }[] = [];
  let token: string | undefined;
  do {
    const res = await r2.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: token }),
    );
    for (const obj of res.Contents ?? []) {
      if (obj.Key) out.push({ key: obj.Key, size: obj.Size ?? 0 });
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return out;
}
