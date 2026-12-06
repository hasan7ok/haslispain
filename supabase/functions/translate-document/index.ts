import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { streamResponse, GatewayError, RateLimitError, PaymentRequiredError } from "npm:@lovable.dev/ai-gateway@0.1.22";
import type {} from "../_shared/ai-gateway/models.d.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const LANGS: Record<string, string> = {
  ar: "Modern Standard Arabic (academic register)",
  en: "English (academic register)",
  es: "Spanish (academic register)",
  fr: "French (academic register)",
  de: "German (academic register)",
  tr: "Turkish (academic register)",
};
const MAX_SEGMENTS = 40;
const MAX_CHARS = 9000;

const SYSTEM = (lang: string) => `You are a senior academic translator specialised in medicine, nursing and the sciences. Translate each segment into ${lang}.
Rules:
- Read the whole batch first; translate meaning in context, never word-for-word. Produce natural, correct, academic prose.
- Preserve scientific, medical, nursing, anatomical, pharmacological and procedural terminology precisely. For a key technical term, give the established translation followed by the original term in parentheses the first time it appears in a segment, e.g. "احتشاء عضلة القلب (Myocardial infarction)".
- Use the provided glossary consistently; reuse exactly the same translation for repeated terms.
- Never omit, summarise, shorten or merge any sentence, heading, question, option, answer or note. Never add information that is not in the source.
- Keep numbers, units, symbols, formulas, equations, drug doses, citations and reference markers exactly as written.
- Keep list numbering/lettering and question labels (e.g. "1.", "a)", "Q3") as in the source.
- If a segment is garbled, unreadable or meaningless OCR noise, do not guess: output "[نص غير واضح في الأصل]" (or the equivalent in the target language) for the unclear part only.
- If a segment is already only numbers/symbols/a name that should not be translated, return it unchanged.
- Return one translation for every input id, same ids. Also return newly established key terms (max 15) as glossary entries.`;

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["translations", "glossary"],
  properties: {
    translations: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["id", "translation"],
        properties: { id: { type: "string" }, translation: { type: "string" } },
      },
    },
    glossary: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["term", "translation"],
        properties: { term: { type: "string" }, translation: { type: "string" } },
      },
    },
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return json({ error: "يجب تسجيل الدخول" }, 401);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user } } = await sb.auth.getUser(authHeader.slice(7));
  if (!user) return json({ error: "يجب تسجيل الدخول" }, 401);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "طلب غير صالح" }, 400); }
  const segments = Array.isArray(body?.segments) ? body.segments : [];
  const lang = LANGS[body?.targetLang] ?? LANGS.ar;
  const glossary = Array.isArray(body?.glossary) ? body.glossary.slice(0, 120) : [];
  const context = typeof body?.context === "string" ? body.context.slice(0, 1500) : "";
  if (!segments.length || segments.length > MAX_SEGMENTS) return json({ error: "عدد أجزاء غير صالح" }, 400);
  const clean = segments.map((s: any) => ({ id: String(s?.id ?? ""), text: String(s?.text ?? "") }));
  if (clean.some((s) => !s.id) || clean.reduce((n, s) => n + s.text.length, 0) > MAX_CHARS) {
    return json({ error: "حجم الدفعة كبير" }, 400);
  }

  const userMsg = [
    glossary.length ? `Glossary (must reuse):\n${glossary.map((g: any) => `${g.term} => ${g.translation}`).join("\n")}` : "",
    context ? `Preceding context (do not translate, for understanding only):\n${context}` : "",
    `Segments (JSON):\n${JSON.stringify(clean)}`,
  ].filter(Boolean).join("\n\n");

  try {
    const stream = await streamResponse({
      model: "openai/gpt-6-astra",
      instructions: SYSTEM(lang),
      input: [{ role: "user", content: userMsg }],
      text: { format: { type: "json_schema", name: "translation_batch", schema, strict: true } },
    });
    let out = "";
    for await (const ev of stream) {
      if (ev.type === "response.output_text.delta") out += ev.delta;
    }
    const parsed = JSON.parse(out);
    const map = new Map<string, string>(parsed.translations.map((t: any) => [t.id, t.translation]));
    const missing = clean.filter((s) => !map.get(s.id)?.trim() && s.text.trim()).map((s) => s.id);
    if (missing.length) return json({ error: "ترجمة ناقصة", missing }, 502);
    return json({ translations: clean.map((s) => ({ id: s.id, translation: map.get(s.id) ?? "" })), glossary: parsed.glossary });
  } catch (e) {
    if (e instanceof RateLimitError) return json({ error: "ضغط كبير على خدمة الترجمة، أعد المحاولة بعد قليل", code: "rate_limited" }, 429);
    if (e instanceof PaymentRequiredError) return json({ error: "انتهى رصيد الذكاء الاصطناعي لهذا الموقع", code: "credits" }, 402);
    if (e instanceof GatewayError) { console.error("gateway", e.code, e.message); return json({ error: "تعذرت الترجمة لهذا الجزء" }, 502); }
    console.error(e);
    return json({ error: "تعذرت قراءة رد الترجمة" }, 502);
  }
});
