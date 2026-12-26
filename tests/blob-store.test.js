// Testy adaptera Netlify Blobs (netlify/functions/_lib/blobStore.js).
// Uruchamiane bezpośrednio node'em (wzorzec jak tests/kos-store-seed.test.js):
//   node tests/blob-store.test.js
//
// Pokrywane regressje:
//   A. Seed musi trafić do ODPOWIEDZI na pierwszym wołaniu (kolejność
//      listEntries -> seed w readEntryStore).
//   B. Nieudany odczyt Blobs NIE może na trwale przełączyć store'a na
//      magazyn in-memory (negatywny cache) — przy kolejnej próbie
//      wracamy do prawdziwego magazynu.
//   C. Fallback in-memory nadal działa w dev/bez Blobs.
//   D. Seed-once: skasowany wpis nie wraca przy kolejnych odczytach.

const assert = require("assert");

// ---------------------------------------------------------------
// Fake Netlify Blobs — sterowany trybami: "up" (działa) / "down"
// (każdy odczyt rzuca, jak przy MissingBlobsEnvironmentError).
// ---------------------------------------------------------------
const fake = {
  mode: "up",
  data: new Map(), // key -> { value, etag }
  etagCounter: 0,
};

function resetFake() {
  fake.mode = "up";
  fake.data = new Map();
  fake.etagCounter = 0;
}

const failIfDown = () => {
  if (fake.mode === "down") {
    throw new Error("MissingBlobsEnvironmentError: Blobs niedostępne (test)");
  }
};

const fakeBlobs = {
  getStore: (_name, _options) => ({
    async get(key, options) {
      failIfDown();
      const entry = fake.data.get(key);
      if (!entry) return null;
      return options && options.type === "json" ? JSON.parse(entry.value) : entry.value;
    },
    async getWithMetadata(key, options) {
      failIfDown();
      const entry = fake.data.get(key);
      if (!entry) return null;
      const data = options && options.type === "json" ? JSON.parse(entry.value) : entry.value;
      return { data, etag: entry.etag, metadata: {} };
    },
    async getMetadata(key) {
      failIfDown();
      const entry = fake.data.get(key);
      if (!entry) return null;
      return { etag: entry.etag, metadata: {} };
    },
    async set(key, value, options = {}) {
      failIfDown();
      const existing = fake.data.get(key);
      if (options.onlyIfNew && existing) return { modified: false };
      if (options.onlyIfMatch && (!existing || existing.etag !== options.onlyIfMatch)) {
        return { modified: false };
      }
      const etag = `"fake-${++fake.etagCounter}"`;
      fake.data.set(key, { value: String(value), etag });
      return { modified: true, etag };
    },
    async setJSON(key, value, options = {}) {
      return this.set(key, JSON.stringify(value), options);
    },
    async delete(key) {
      failIfDown();
      fake.data.delete(key);
    },
    async list({ prefix = "" } = {}) {
      failIfDown();
      const blobs = [];
      for (const [key, entry] of fake.data) {
        if (key.startsWith(prefix)) blobs.push({ key, etag: entry.etag });
      }
      return { blobs, directories: [] };
    },
  }),
};

// Wstrzykujemy fake do require cache PRZED załadowaniem blobStore.
const blobsPath = require.resolve("@netlify/blobs");
require.cache[blobsPath] = {
  id: blobsPath,
  filename: blobsPath,
  loaded: true,
  exports: fakeBlobs,
};

const BLOBSTORE_PATH = require.resolve("../netlify/functions/_lib/blobStore");
function freshModule() {
  delete require.cache[BLOBSTORE_PATH];
  return require(BLOBSTORE_PATH);
}

// Definicja entry-store'a jak w kos-store (prefiks + seed + legacy).
const SEED_DOC = {
  personal: [{ name: "CelA" }, { name: "CelB" }],
  factions: [{ name: "KlanX" }],
};
const toEntries = (doc) => [
  ...(doc.personal || []).map((t) => ({ key: `targets/personal/${encodeURIComponent(t.name)}`, data: t })),
  ...(doc.factions || []).map((t) => ({ key: `targets/faction/${encodeURIComponent(t.name)}`, data: t })),
];
const DEF = {
  storeName: "zpk-kos-test",
  prefix: "targets/",
  legacyKey: "targets",
  seed: SEED_DOC,
  toEntries,
};

(async () => {
  // ============================================================
  // A. Seed musi być widoczny w odpowiedzi już na PIERWSZYM odczycie
  // ============================================================
  resetFake();
  {
    const { readEntryStore } = freshModule();
    const { entries } = await readEntryStore({}, DEF);
    const expected = toEntries(SEED_DOC).length;
    assert.strictEqual(
      entries.length,
      expected,
      `A: pierwsze wołanie musi zwrócić ${expected} wpisy z seeda, dostało ${entries.length}`
    );
    const names = entries.map((e) => e.data.name).sort();
    assert.deepStrictEqual(names, ["CelA", "CelB", "KlanX"], "A: nazwy z seeda");
    console.log("A OK — świeży magazyn: seed widoczny od razu (pierwsze wołanie)");
  }

  // ============================================================
  // B. Awaria Blobs nie może na trwale zakleszczyć store'a in-memory
  // ============================================================
  resetFake();
  {
    const mod = freshModule();

    // 1) Blobs padają -> fallback in-memory
    fake.mode = "down";
    const mem = await mod.resolveStore({}, "zpk-kos-test", "targets", SEED_DOC);
    assert.ok(mem, "B: fallback zwraca jakiś store");

    // 2) Blobs wracają do zdrowia
    fake.mode = "up";
    const second = await mod.resolveStore({}, "zpk-kos-test", "targets", SEED_DOC);

    // Zapis przez zwrócony store musi wylądować w PRAWDZIWYM magazynie.
    await second.setJSON("targets/personal/CelZ", { name: "CelZ" });
    assert.ok(
      fake.data.has("targets/personal/CelZ"),
      "B: po powrocie Blobs zapis musi iść do prawdziwego magazynu, nie do zakleszczonego in-memory"
    );
    console.log("B OK — po ustąpieniu awarii Blobs store wraca do prawdziwego magazynu");
  }

  // ============================================================
  // D. Seed-once: skasowany wpis NIE może wrócić po kolejnym odczycie
  //    (marker _meta/seeded). To gwarancja, dla której entry-store
  //    zastąpił wcześniejszy merge-seed — ten ostatni przywracał
  //    usuwane cele przy każdym GET.
  // ============================================================
  resetFake();
  {
    const { readEntryStore, removeEntry } = freshModule();

    // Pierwsze wołanie zasiewa magazyn.
    const first = await readEntryStore({}, DEF);
    assert.strictEqual(first.entries.length, 3, "D: start = 3 wpisy z seeda");

    // Admin kasuje jeden cel.
    const victim = first.entries.find((e) => e.data.name === "CelA");
    assert.ok(victim, "D: cel CelA istnieje przed usunięciem");
    await removeEntry(first.store, victim.key);

    // Kolejne odczyty NIE mogą przywrócić skasowanego wpisu.
    for (let i = 0; i < 3; i += 1) {
      const again = await readEntryStore({}, DEF);
      assert.strictEqual(
        again.entries.length,
        2,
        `D: po usunięciu powinno zostać 2 wpisy (odczyt #${i + 1}), jest ${again.entries.length}`
      );
      assert.ok(
        !again.entries.some((e) => e.data.name === "CelA"),
        "D: skasowany cel nie może wrócić"
      );
    }
    console.log("D OK — seed-once: skasowany cel nie wraca przy kolejnych odczytach");
  }

  // ============================================================
  // C. Fallback in-memory nadal działa, gdy Blobs są niedostępne
  // ============================================================
  resetFake();
  {
    const mod = freshModule();
    fake.mode = "down";
    const store = await mod.resolveStore({}, "zpk-mem-test", "k", {});
    await store.setJSON("k", { hello: "world" });
    const back = await store.get("k", { type: "json" });
    assert.deepStrictEqual(back, { hello: "world" }, "C: in-memory fallback zapisuje i odczytuje");
    console.log("C OK — brak Blobs = działający fallback in-memory (dev/testy)");
  }

  console.log("\n✅ WSZYSTKIE TESTY blobStore PRZESZŁY (4/4)");
})().catch((err) => {
  console.error("\n❌ TEST FAILED:", err.message);
  process.exit(1);
});