import type { FastifyHelmetOptions } from "@fastify/helmet";

/** Kopfzeilen beider Dienste: Anwendung und getrenntes Kundenportal */
export const helmetOptions = (isSecure: boolean): FastifyHelmetOptions => ({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"],
      // OpenUI5 und Carbon setzen Inline-Styles; Skripte bleiben auf eigene Dateien beschränkt
      styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"], fontSrc: ["'self'", "data:"],
    },
  },
  strictTransportSecurity: isSecure ? { maxAge: 31_536_000 } : false,
  referrerPolicy: { policy: "no-referrer" },
});
