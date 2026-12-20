import net from "node:net";
import tls from "node:tls";

export type SmtpAttachment = {
  filename: string;
  contentType: string;
  data: Buffer;
};

export type SmtpMessage = {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  attachments?: SmtpAttachment[];
  timeoutMs?: number;
  /** "plain" is for local automated tests only. Production uses implicit TLS or STARTTLS. */
  mode?: "implicit-tls" | "starttls" | "plain";
};

export async function sendSmtpMail(message: SmtpMessage): Promise<void> {
  const timeoutMs = message.timeoutMs ?? 4000;
  const mode = message.mode ?? (message.port === 465 ? "implicit-tls" : "starttls");
  const opened = await openSmtpSocket(message.host, message.port, timeoutMs, mode);
  let socket = opened.socket;
  let reader = opened.reader;
  try {
    await expectCode(reader, [220]);
    await sendCommand(socket, reader, `EHLO gulfsouthstumpgrinding.com`, [250]);
    if (mode === "starttls") {
      await sendCommand(socket, reader, "STARTTLS", [220]);
      socket = await upgradeToTls(socket, message.host);
      reader = createReader(socket);
      await sendCommand(socket, reader, `EHLO gulfsouthstumpgrinding.com`, [250]);
    }
    await sendCommand(socket, reader, "AUTH LOGIN", [334]);
    await sendCommand(socket, reader, Buffer.from(message.user).toString("base64"), [334]);
    await sendCommand(socket, reader, Buffer.from(message.password).toString("base64"), [235]);
    await sendCommand(socket, reader, `MAIL FROM:<${message.from}>`, [250]);
    for (const recipient of message.to) {
      await sendCommand(socket, reader, `RCPT TO:<${recipient}>`, [250, 251]);
    }
    await sendCommand(socket, reader, "DATA", [354]);
    await sendCommand(socket, reader, `${buildMime(message)}\r\n.`, [250]);
    await sendCommand(socket, reader, "QUIT", [221]);
  } finally {
    socket.end();
  }
}

export function buildMime(message: SmtpMessage): string {
  const attachments = message.attachments ?? [];
  const headers = [
    `From: ${message.from}`,
    `To: ${message.to.join(", ")}`,
    `Subject: ${encodeHeader(message.subject)}`,
    "MIME-Version: 1.0",
  ];
  if (attachments.length === 0) {
    return [...headers, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", dotStuff(message.text)].join(
      "\r\n"
    );
  }
  const boundary = `gssg_${Date.now().toString(36)}`;
  const parts = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    dotStuff(message.text),
  ];
  for (const attachment of attachments) {
    parts.push(
      `--${boundary}`,
      `Content-Type: ${attachment.contentType}; name="${attachment.filename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${attachment.filename}"`,
      "",
      attachment.data.toString("base64").replace(/(.{76})/g, "$1\r\n")
    );
  }
  parts.push(`--${boundary}--`);
  return parts.join("\r\n");
}

function encodeHeader(value: string): string {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value).toString("base64")}?=`;
}

function dotStuff(text: string): string {
  return text.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
}

type SmtpSocket = net.Socket;

function openSmtpSocket(
  host: string,
  port: number,
  timeoutMs: number,
  mode: NonNullable<SmtpMessage["mode"]>
): Promise<{ socket: SmtpSocket; reader: ReplyReader }> {
  return new Promise((resolve, reject) => {
    const socket = mode === "implicit-tls" ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    const reader = createReader(socket);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("smtp_timeout"));
    }, timeoutMs);
    const fail = (error: Error) => {
      clearTimeout(timer);
      reject(error);
    };
    socket.once("error", fail);
    socket.once(mode === "implicit-tls" ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      socket.removeListener("error", fail);
      resolve({ socket, reader });
    });
  });
}

function upgradeToTls(socket: SmtpSocket, host: string): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: host });
    secure.once("secureConnect", () => resolve(secure));
    secure.once("error", reject);
  });
}

type ReplyReader = { read: () => Promise<string> };

function createReader(socket: SmtpSocket): ReplyReader {
  let buffer = "";
  const waiters: Array<(reply: string) => void> = [];
  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    drain();
  });
  function drain() {
    while (waiters.length > 0) {
      const lines = buffer.split("\r\n");
      const completeIndex = lines.slice(0, -1).findIndex((line) => /^\d{3} /.test(line));
      if (completeIndex === -1) return;
      const reply = lines.slice(0, completeIndex + 1).join("\r\n");
      buffer = lines.slice(completeIndex + 1).join("\r\n");
      waiters.shift()?.(reply);
    }
  }
  return {
    read: () =>
      new Promise((resolve) => {
        waiters.push(resolve);
        drain();
      }),
  };
}

async function sendCommand(socket: SmtpSocket, reader: ReplyReader, command: string, ok: number[]): Promise<string> {
  socket.write(`${command}\r\n`);
  return expectCode(reader, ok);
}

async function expectCode(reader: ReplyReader, ok: number[]): Promise<string> {
  const reply = await reader.read();
  const code = Number(reply.slice(0, 3));
  if (!ok.includes(code)) throw new Error(`smtp_${code}`);
  return reply;
}
