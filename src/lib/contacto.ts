import "server-only";

/** Correo de ayuda al comprador: el mismo en la página, los avisos y los correos. */
export const correoSoporte = () => process.env.EMAIL_REPLY_TO?.trim() || "admin@illapasystems.com";
