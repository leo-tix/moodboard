import { z } from "zod";

const categorySelectionSchema = z.object({
  categoryId: z.string(),
  subcategoryId: z.string().optional().nullable(),
});

export const createInspirationSchema = z.object({
  title: z.string().min(1, "Titre requis").max(255),
  description: z.string().max(2000).optional(),
  author: z.string().max(255).optional(),
  year: z.number().int().min(1000).max(new Date().getFullYear() + 1).optional(),
  country: z.string().max(100).optional(),
  exposition: z.string().max(255).optional(),
  location: z.string().max(255).optional(),
  source: z.string().max(255).optional(),
  sourceUrl: z.string().url().optional().or(z.literal("")),
  // Multiple categories via junction table
  categories: z.array(categorySelectionSchema).default([]),
  tags: z.array(z.string()).default([]),
});

export const updateInspirationSchema = createInspirationSchema.partial().extend({
  // `year: null` efface l'année (champ vidé dans le carnet de visite) — sans
  // ça l'année effacée revenait au rechargement (audit visites 2026-12-08).
  year: z.number().int().min(1000).max(new Date().getFullYear() + 1).nullable().optional(),
  isArchived: z.boolean().optional(),
  isAccepted: z.boolean().optional(),
  // Sous-ensemble de `tags` accepté depuis une suggestion IA (AiSuggestPanel)
  // dans CETTE sauvegarde — sert uniquement à poser Tag.source=AI à la
  // création du tag (voir PATCH /api/inspirations/[id]). Un tag déjà
  // existant garde sa source d'origine, `source` ne se pose qu'une fois.
  aiTagNames: z.array(z.string()).optional(),
});

export type CreateInspirationInput = z.infer<typeof createInspirationSchema>;
export type UpdateInspirationInput = z.infer<typeof updateInspirationSchema>;
export type CategorySelection = z.infer<typeof categorySelectionSchema>;
