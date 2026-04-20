import { Check, X } from "lucide-react";

const RULES: Array<{ label: string; test: (p: string) => boolean }> = [
  { label: "At least 10 characters", test: p => p.length >= 10 },
  { label: "Uppercase letter", test: p => /[A-Z]/.test(p) },
  { label: "Lowercase letter", test: p => /[a-z]/.test(p) },
  { label: "Digit", test: p => /[0-9]/.test(p) },
  { label: "Symbol", test: p => /[^A-Za-z0-9]/.test(p) },
];

export function passwordMeetsPolicy(p: string): boolean {
  return RULES.every(r => r.test(p));
}

export function PasswordPolicyHint({ password }: { password: string }) {
  return (
    <ul className="text-[11px] space-y-0.5 mt-1">
      {RULES.map(r => {
        const ok = r.test(password);
        return (
          <li key={r.label} className={`flex items-center gap-1.5 ${ok ? "text-emerald-600" : "text-gray-500"}`}>
            {ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
            {r.label}
          </li>
        );
      })}
    </ul>
  );
}
