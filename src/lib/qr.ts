import "server-only";

import QRCode from "qrcode";

import { urlEntrada } from "@/lib/entrada-url";

export function generarQrEntrada(id: string) {
  return QRCode.toBuffer(urlEntrada(id), {
    type: "png",
    errorCorrectionLevel: "M",
    margin: 2,
    width: 480,
  });
}

export async function generarQrEntradaDataUrl(id: string) {
  const png = await generarQrEntrada(id);
  return `data:image/png;base64,${png.toString("base64")}`;
}
