
import { createInterface } from "node:readline";

const rl = () =>
  createInterface({
    input: process.stdin,
    output: process.stdout,
  });

export function ask(
  question: string,
  defaultValue?: string,
): Promise<string> {
  return new Promise((resolve) => {
    const r = rl();
    const prompt = defaultValue
      ? `${question} [default ${defaultValue}]: `
      : `${question}: `;
    r.question(prompt, (answer) => {
      r.close();
      const value = answer.trim() || defaultValue || "";
      resolve(value);
    });
  });
}

export function askPassword(question: string): Promise<string> {
  return new Promise((resolve) => {
    const r = rl();
    r.question(`${question}: `, (answer) => {
      r.close();
      resolve(answer.trim());
    });
  });
}

export async function confirm(
  question: string,
  defaultYes = false,
): Promise<boolean> {
  const hint = defaultYes ? "[Y/n]" : "[y/N]";
  const answer = await ask(`${question} ${hint}`);
  if (!answer) return defaultYes;
  return answer.toLowerCase().startsWith("y");
}

export async function select(
  question: string,
  options: { label: string; value: string }[],
): Promise<string> {
  console.log(`\n${question}`);
  for (let i = 0; i < options.length; i++) {
    console.log(`  ${i + 1}) ${options[i].label}`);
  }
  while (true) {
    const answer = await ask("Select an option");
    const idx = parseInt(answer, 10) - 1;
    if (idx >= 0 && idx < options.length) {
      return options[idx].value;
    }
    console.log("  Invalid choice, please try again.");
  }
}

export async function multiSelect(
  question: string,
  options: { label: string; value: string }[],
  allowEmpty = false,
): Promise<string[]> {
  console.log(`\n${question}`);
  for (let i = 0; i < options.length; i++) {
    console.log(`  ${i + 1}) ${options[i].label}`);
  }
  while (true) {
    const hint = allowEmpty ? "(Enter to skip)" : "(Comma separated, e.g. 1,2)";
    const answer = await ask(`Please select ${hint}`);
    if (!answer && allowEmpty) return [];
    if (!answer) continue;
    const indices = answer
      .split(",")
      .map((s) => parseInt(s.trim(), 10) - 1)
      .filter((i) => i >= 0 && i < options.length);
    if (indices.length > 0) {
      return indices.map((i) => options[i].value);
    }
    console.log("  Invalid choice, please try again.");
  }
}

export function info(msg: string): void {
  console.log(`  ${msg}`);
}

export function success(msg: string): void {
  console.log(`  ✅ ${msg}`);
}

export function warn(msg: string): void {
  console.log(`  ⚠️  ${msg}`);
}

export function error(msg: string): void {
  console.log(`  ❌ ${msg}`);
}

export function step(msg: string): void {
  console.log(`  ⏳ ${msg}`);
}

export function heading(title: string): void {
  console.log("");
  console.log(`=== ${title} ===`);
  console.log("");
}
