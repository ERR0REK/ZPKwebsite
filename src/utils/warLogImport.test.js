import {
  parseWarLogsImport,
  rejectReason,
  MAX_IMPORT_ENTRIES,
} from "./warLogImport";

const good = (over = {}) => ({
  opponent: "ESF",
  date: "2026-12-31",
  result: "WIN",
  ...over,
});

describe("parseWarLogsImport — kształty wejścia", () => {
  test("czyta { logs: [...] } (kształt src/data/warLogs.json)", () => {
    const r = parseWarLogsImport(
      JSON.stringify({ logs: [good(), good({ opponent: "INN" })] })
    );
    expect(r.ok).toBe(true);
    expect(r.logs).toHaveLength(2);
    expect(r.rejected).toHaveLength(0);
  });

  test("czyta gołą tablicę [...]", () => {
    const r = parseWarLogsImport(JSON.stringify([good()]));
    expect(r.ok).toBe(true);
    expect(r.logs).toHaveLength(1);
  });

  test("czyta pojedynczy { log: {...} }", () => {
    const r = parseWarLogsImport(JSON.stringify({ log: good() }));
    expect(r.ok).toBe(true);
    expect(r.logs).toHaveLength(1);
  });
});

describe("parseWarLogsImport — odrzucanie pojedynczych wpisów", () => {
  test("jeden zły wpis nie blokuje dobrych", () => {
    const r = parseWarLogsImport(
      JSON.stringify({ logs: [good(), { opponent: "" }, good({ opponent: "INN" })] })
    );
    expect(r.ok).toBe(true);
    expect(r.logs).toHaveLength(2);
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0].index).toBe(1);
  });

  test("rzuca id — import nie może nadpisać istniejącego raportu", () => {
    const r = parseWarLogsImport(JSON.stringify({ logs: [good({ id: 12345 })] }));
    expect(r.ok).toBe(true);
    expect(r.logs[0]).not.toHaveProperty("id");
    expect(r.logs[0].opponent).toBe("ESF");
  });

  test("pusty dokument to błąd, nie udany import z zerem wpisów", () => {
    const r = parseWarLogsImport(JSON.stringify({ logs: [] }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/żadnych raportów/i);
  });
});

describe("parseWarLogsImport — błędy wejścia", () => {
  test("zły JSON", () => {
    const r = parseWarLogsImport("{ nie json");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Nieprawidłowy JSON/);
  });

  test("treść pusta", () => {
    expect(parseWarLogsImport("   ").ok).toBe(false);
  });

  test("nieznany kształt dokumentu", () => {
    const r = parseWarLogsImport(JSON.stringify({ foo: "bar" }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Nie rozpoznaję kształtu/);
  });

  test("powyżej limitu wpisów", () => {
    const many = Array.from({ length: MAX_IMPORT_ENTRIES + 1 }, () => good());
    const r = parseWarLogsImport(JSON.stringify({ logs: many }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Za dużo raportów/);
  });
});

describe("rejectReason — te same reguły co isValidLog() w war-store.js", () => {
  test("akceptuje poprawny wpis", () => {
    expect(rejectReason(good())).toBeNull();
  });

  test("opponent jest wymagany", () => {
    expect(rejectReason({ date: "2026-12-31" })).toMatch(/opponent/);
    expect(rejectReason({ opponent: "   " })).toMatch(/opponent/);
  });

  test("odrzuca tablicę jako wpis", () => {
    expect(rejectReason([])).toMatch(/nie jest obiektem/);
  });

  test("date musi być RRRR-MM-DD", () => {
    expect(rejectReason(good({ date: "31-12-2026" }))).toMatch(/date/);
  });

  test("result tylko z dozwolonej czwórki", () => {
    expect(rejectReason(good({ result: "MEH" }))).toMatch(/result/);
    expect(rejectReason(good({ result: "EASY_WIN" }))).toBeNull();
  });

  test("KD musi być tablicą { name, kills, deaths }", () => {
    expect(rejectReason(good({ enemyKD: "nie tablica" }))).toMatch(/enemyKD/);
    expect(rejectReason(good({ memberKD: [{ name: "A", kills: 1 }] }))).toMatch(/memberKD/);
    expect(rejectReason(good({ enemyKD: [{ name: "A", kills: 1, deaths: 2 }] }))).toBeNull();
  });

  test("pole dłuższe niż 2000 znaków odpada", () => {
    expect(rejectReason(good({ reason: "x".repeat(2001) }))).toMatch(/2000/);
  });
});