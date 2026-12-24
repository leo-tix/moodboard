import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// Chez l'hébergeur, `require()` d'un module ES est refusé (ERR_REQUIRE_ESM),
// alors que Node l'accepte en local : le nettoyeur de texte y a fait planter
// toute la réception des photos (2026-12-24). On le charge ici comme là-bas.
it.each(["isomorphic-dompurify", "sharp"])("%s se charge sans require() de module ES", (paquet) => {
  const sortie = execFileSync(process.execPath, ["--no-experimental-require-module", "-e", `require(${JSON.stringify(paquet)}); console.log("ok")`], { cwd: process.cwd() });
  expect(sortie.toString().trim()).toBe("ok");
});
