import { z } from "zod";

// Validation des routes de l'explorateur de planches (dossiers / sous-dossiers).

const id = z.string().min(1).max(64);
const folderName = z
  .string()
  .transform((s) => s.trim().slice(0, 120))
  .transform((s) => s || "Sans titre");

export const folderCreateSchema = z.object({
  name: folderName.optional(),
  parentId: id.nullable().optional(),
});

export const folderPatchSchema = z.object({
  name: folderName.optional(),
  order: z.number().int().min(0).max(1_000_000).optional(),
});

// Déplacement groupé (glisser-déposer, « Déplacer vers… », multi-sélection).
export const folderMoveSchema = z
  .object({
    folderIds: z.array(id).max(500).default([]),
    boardIds: z.array(id).max(500).default([]),
    /** Dossier de destination ; null = racine. */
    targetId: id.nullable(),
  })
  .refine((b) => b.folderIds.length + b.boardIds.length > 0, { message: "Rien à déplacer" });

export const boardReorderSchema = z.object({
  items: z
    .array(
      z.object({
        id,
        order: z.number().int().min(0).max(1_000_000),
        folderId: id.nullable().optional(),
      }),
    )
    .min(1)
    .max(1000),
});

export const boardCreateSchema = z.object({
  folderId: id.nullable().optional(),
});
