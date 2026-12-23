import pkg from "../package.json" with { type: "json" };

/** Build-Angaben setzt das Docker-Image; in der Entwicklung gilt die Version aus package.json. */
export const buildInfo = {
  version: process.env.NEXORA_BUILD_VERSION || pkg.version,
  commit: process.env.NEXORA_COMMIT || null,
};
