"use client";

import { evaluatePassword, PASSWORD_MIN_LENGTH } from "@/lib/password-policy";

const REQUIREMENTS = [
  { key: "minLength", label: `At least ${PASSWORD_MIN_LENGTH} characters` },
  { key: "uppercase", label: "One uppercase letter (A-Z)" },
  { key: "lowercase", label: "One lowercase letter (a-z)" },
  { key: "number", label: "One number (0-9)" },
  { key: "special", label: "One special character (!@#$%^&*)" },
] as const;

interface PasswordPolicyChecklistProps {
  password: string;
}

/**
 * Live checklist shown under every password field.
 * It does not block typing; the form submit handlers do the validation.
 */
export function PasswordPolicyChecklist({ password }: Readonly<PasswordPolicyChecklistProps>) {
  if (!password) return null;

  const { checks } = evaluatePassword(password);

  return (
    <div className="mt-2 p-2.5 bg-stone-50/90 rounded-xl border border-stone-200/90 space-y-1.5">
      <p className="text-[10px] uppercase font-bold text-stone-500 tracking-wider">
        Password requirements
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[10px] sm:text-[11px] font-semibold">
        {REQUIREMENTS.map((item) => {
          const isValid = checks[item.key];

          return (
            <span
              key={item.key}
              className={`px-2 py-1 rounded-lg border flex items-center gap-1.5 transition-all ${
                isValid
                  ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                  : "bg-white text-stone-400 border-stone-200"
              }`}
            >
              <span className={isValid ? "text-emerald-600" : "text-stone-400"}>
                {isValid ? "✓" : "○"}
              </span>
              <span>{item.label}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
