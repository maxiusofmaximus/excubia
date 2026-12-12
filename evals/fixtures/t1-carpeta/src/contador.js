import { readFileSync, writeFileSync, existsSync } from "node:fs";
const file = "visitas.txt";
const n = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
writeFileSync(file, String(n + 1));
console.log(`Visitas: ${n + 1}`);
