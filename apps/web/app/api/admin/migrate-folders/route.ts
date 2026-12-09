import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth/current";

// ROUTE TEMPORAIRE (2026-12-09) — ajoute moodboard_folders.parentId dans la
// base de PRODUCTION, dont l'URL (variable Vercel « sensitive ») n'est
// lisible par personne. SQL idempotent (relançable sans effet), généré par
// `prisma migrate diff`. À supprimer dès la migration faite.
export async function POST() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  await db.$executeRawUnsafe(`ALTER TABLE "moodboard_folders" ADD COLUMN IF NOT EXISTS "parentId" TEXT`);
  await db.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS "moodboard_folders_parentId_idx" ON "moodboard_folders"("parentId")`,
  );
  await db.$executeRawUnsafe(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'moodboard_folders_parentId_fkey') THEN
      ALTER TABLE "moodboard_folders" ADD CONSTRAINT "moodboard_folders_parentId_fkey"
        FOREIGN KEY ("parentId") REFERENCES "moodboard_folders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
  END $$`);

  const cols = await db.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'moodboard_folders' ORDER BY 1`,
  );
  let host: string | null = null;
  try {
    host = new URL(process.env.DATABASE_URL ?? "").hostname;
  } catch {}
  return NextResponse.json({ ok: true, columns: cols.map((c) => c.column_name), host });
}
