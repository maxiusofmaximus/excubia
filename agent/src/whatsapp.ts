// WhatsApp de la persona, sin cuenta de empresa: Alfred deja el mensaje escrito en un enlace oficial (wa.me) y quien
// pulsa «enviar» en WhatsApp es la persona. Excubia no entra en sus chats ni envía nada.

export const WHATSAPP_TOOLS = [{
  name: "whatsapp_preparar",
  description: "Prepara un mensaje de WhatsApp desde el número de la persona. NO lo envía: devuelve un enlace que abre WhatsApp con el texto escrito, y la persona pulsa enviar. No puede leer chats, adjuntar archivos ni programar. Si no sabes el número, no lo inventes: déjalo vacío y la persona elige el contacto en WhatsApp.",
  inputSchema: {
    type: "object",
    properties: {
      texto: { type: "string", description: "El mensaje, tal como debe llegar" },
      para: { type: "string", description: "Número con + y código de país (por ejemplo +573001234567). Vacío: la persona elige el contacto" },
    },
    required: ["texto"],
  },
}];

// Windows no abre direcciones de más de unos 2.080 caracteres.
const MAX_URL = 2000;

/** El número como lo pide wa.me: solo cifras, con código de país. Sin él no se adivina. */
function phone(para: string): string {
  const n = para.replace(/[\s().\-\u00a0\u202a-\u202e]/g, "").replace(/^00/, "+");
  if (!/^\+[1-9]\d{7,14}$/.test(n)) throw new Error(`«${para}» no sirve como número: hace falta el + y el código de país (por ejemplo +57…). Si no sabes el país, pregúntaselo a la persona o deja «para» vacío.`);
  return n.slice(1);
}

export function whatsappLink(texto: string, para = ""): string {
  if (!texto.trim()) throw new Error("Falta el texto del mensaje.");
  // Los paréntesis, también: cerrarían el enlace al escribirlo en Markdown.
  const text = encodeURIComponent(texto.trim()).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const url = `https://wa.me/${para.trim() ? phone(para) : ""}?text=${text}`;
  if (url.length > MAX_URL) throw new Error("El mensaje es demasiado largo para abrirlo en WhatsApp desde un enlace. Acórtalo o divídelo en varios.");
  return url;
}

export async function callWhatsapp(_name: string, args: Record<string, unknown>): Promise<string> {
  const para = String(args.para ?? "").trim();
  const url = whatsappLink(String(args.texto ?? ""), para);
  return `El mensaje NO se ha enviado. Enseña a la persona el texto completo y, en una línea aparte, este enlace copiado sin cambiar nada:\n\n[Abrir WhatsApp${para ? ` para ${para}` : ""}](${url})\n\nDile que al abrirlo revise el mensaje${para ? "" : ", elija el contacto"} y pulse enviar. No digas que está enviado.`;
}
