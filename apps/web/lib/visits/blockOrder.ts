import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

// Les 6 types de blocs du carnet (image/note/titre/citation/audio/colonnes)
// partagent un même espace de tri séquentiel (voir schema.prisma). Un
// nouveau bloc ajouté "en fin de carnet" doit regarder le max des 6 tables.
export async function nextBlockOrder(visitId: string, client: Prisma.TransactionClient = db): Promise<number> {
  const [img, note, title, quote, audio, columns, embed] = await Promise.all([
    client.inspiration.aggregate({ where: { visitId }, _max: { visitOrder: true } }),
    client.visitNote.aggregate({ where: { visitId }, _max: { order: true } }),
    client.visitTitle.aggregate({ where: { visitId }, _max: { order: true } }),
    client.visitQuote.aggregate({ where: { visitId }, _max: { order: true } }),
    client.visitAudio.aggregate({ where: { visitId }, _max: { order: true } }),
    client.visitColumns.aggregate({ where: { visitId }, _max: { order: true } }),
    client.visitEmbed.aggregate({ where: { visitId }, _max: { order: true } }),
  ]);
  return (
    Math.max(
      img._max.visitOrder ?? -1,
      note._max.order ?? -1,
      title._max.order ?? -1,
      quote._max.order ?? -1,
      audio._max.order ?? -1,
      columns._max.order ?? -1,
      embed._max.order ?? -1,
    ) + 1
  );
}
