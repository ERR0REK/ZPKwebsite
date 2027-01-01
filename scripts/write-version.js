// scripts/write-version.js
//
// Generuje public/version.json przy KAŻDYM buildzie.
//
// Po co: frontend (src/Components/Shared/VersionNotice.jsx) pobiera ten plik
// i porównuje z tym, co zapamiętał w localStorage. Różnica znaczy
// "wyszła nowa wersja strony" — i to jest cała mechanika banera.
//
// Dlaczego nie package.json version: w package.json jest 1.0.0 od dawna i
// NIE zmienia się przy deployu, więc baner zawsze mówiłby to samo. Zamiast
// tego buildId = short SHA z gita + znacznik czasu buildu. Znacznik czasu
// sam z siebie gwarantuje unikat, więc baner działa też wtedy, gdy build
// leci bez dostępu do gita (Netlify ma repo, ale local dev nie zawsze).
//
// Plik trafia do .gitignore: powstaje przy buildzie i nie jest committowany.
// W dev serwowany jest tylko wtedy, gdy ktoś już raz zbudował — VersionNotice
// znosi brak pliku bez błędu.

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const publicDir = path.join(root, "public");
const outPath = path.join(publicDir, "version.json");

function gitShortSha() {
  try {
    return execSync("git rev-parse --short HEAD", {
      cwd: root,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch (err) {
    // Bez gita (archive, CI bez historii) baner i tak działa — ratuje go
    // znacznik czasu. "nogit" to tylko czytelna informacja w logach buildu.
    return "nogit";
  }
}

const builtAt = new Date();
const commit = gitShortSha();
const payload = {
  buildId: `${commit}-${builtAt.toISOString()}`,
  builtAt: builtAt.toISOString(),
  commit,
};

if (!fs.existsSync(publicDir)) {
  fs.mkdirSync(publicDir, { recursive: true });
}
fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");

console.log(`[write-version] ${path.relative(root, outPath)} → ${payload.buildId}`);