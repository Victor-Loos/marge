import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
} from "node:crypto";

// Throwaway self-signed material, rebuilt on every test run so no key ever
// exists on disk or in the repository. Minimal DER encoding only: enough for a
// localhost certificate the TLS stack can parse and then refuse.

function length(bytes: number): Buffer {
  if (bytes < 0x80) return Buffer.from([bytes]);
  const octets: number[] = [];
  for (let rest = bytes; rest > 0; rest = Math.floor(rest / 256)) {
    octets.unshift(rest % 256);
  }
  return Buffer.from([0x80 | octets.length, ...octets]);
}

function tlv(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

function integer(value: Buffer): Buffer {
  let body = value;
  let start = 0;
  while (start < body.length - 1 && body[start] === 0) start += 1;
  body = body.subarray(start);
  if (body[0]! & 0x80) body = Buffer.concat([Buffer.from([0]), body]);
  return tlv(0x02, body);
}

function oid(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const encoded: number[] = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const group: number[] = [];
    let rest = part;
    do {
      group.unshift(rest & 0x7f);
      rest = Math.floor(rest / 128);
    } while (rest > 0);
    for (let index = 0; index < group.length - 1; index += 1) {
      group[index] = group[index]! | 0x80;
    }
    encoded.push(...group);
  }
  return tlv(0x06, Buffer.from(encoded));
}

const SHA256_WITH_RSA = tlv(0x30, oid("1.2.840.113549.1.1.11"), tlv(0x05));

function commonName(value: string): Buffer {
  return tlv(
    0x30,
    tlv(0x31, tlv(0x30, oid("2.5.4.3"), tlv(0x0c, Buffer.from(value, "utf8")))),
  );
}

function utcTime(date: Date): Buffer {
  const pair = (value: number) => String(value).padStart(2, "0");
  const stamp =
    pair(date.getUTCFullYear() % 100) +
    pair(date.getUTCMonth() + 1) +
    pair(date.getUTCDate()) +
    pair(date.getUTCHours()) +
    pair(date.getUTCMinutes()) +
    pair(date.getUTCSeconds()) +
    "Z";
  return tlv(0x17, Buffer.from(stamp, "ascii"));
}

function extension(dotted: string, critical: boolean, value: Buffer): Buffer {
  return tlv(
    0x30,
    oid(dotted),
    ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []),
    tlv(0x04, value),
  );
}

function pem(label: string, der: Buffer): string {
  const body = der.toString("base64").match(/.{1,64}/g)!.join("\n");
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

export interface SelfSignedMaterial {
  key: string;
  cert: string;
}

export function createSelfSignedCertificate(commonNameValue = "localhost"): SelfSignedMaterial {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const subject = commonName(commonNameValue);
  // UTCTime only encodes years below 2050; stay inside that range.
  const notBefore = new Date(Date.now() - 60_000);
  const notAfter = new Date(Date.now() + 3_650 * 24 * 60 * 60 * 1_000);

  const extensions = tlv(
    0x30,
    extension("2.5.29.14", false, tlv(0x04, createHash("sha1").update(spki).digest())),
    extension(
      "2.5.29.19",
      true,
      tlv(0x30, tlv(0x01, Buffer.from([0xff]))),
    ),
    extension(
      "2.5.29.17",
      false,
      tlv(
        0x30,
        tlv(0x82, Buffer.from(commonNameValue, "ascii")),
        tlv(0x87, Buffer.from([127, 0, 0, 1])),
      ),
    ),
  );

  const serial = integer(randomBytes(8));
  const tbs = tlv(
    0x30,
    tlv(0xa0, integer(Buffer.from([2]))),
    serial,
    SHA256_WITH_RSA,
    subject,
    tlv(0x30, utcTime(notBefore), utcTime(notAfter)),
    subject,
    spki,
    tlv(0xa3, extensions),
  );
  const signature = cryptoSign("sha256", tbs, privateKey);
  const certificate = tlv(0x30, tbs, SHA256_WITH_RSA, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));

  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: pem("CERTIFICATE", certificate),
  };
}
