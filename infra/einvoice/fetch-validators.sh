#!/usr/bin/env bash
# Beschafft die offiziellen Prüfwerkzeuge für E-Rechnungen in festen Versionen und baut daraus ein lokales Prüfverzeichnis:
#   KoSIT Validator (Maven Central), Prüfkonfiguration XRechnung, Schematron-Regeln XRechnung und CEN/EN 16931 (Git), veraPDF (Maven Central).
# Die Regeln werden wie im build.xml der KoSIT-Konfiguration übersetzt, beschränkt auf die Syntax UN/CEFACT CII; UBL-Szenarien entfallen,
# weil Nexora One CII erzeugt und die UBL-Schemas nur bei OASIS liegen. Im Repository liegen nur diese Beschaffung und die Prüfsummen.
# Aufruf: infra/einvoice/fetch-validators.sh [Zielverzeichnis]   (Standard: data/einvoice)   Braucht: bash, git, curl, JDK 17+, Maven
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
target="${1:-$here/../../data/einvoice}"
mkdir -p "$target"; target="$(cd "$target" && pwd)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

VALIDATOR=1.6.3; SCHXSLT=1.10.1; VERAPDF=1.28.2; BUNDLE=2026-08-31; XRECHNUNG=3.0.2; RULES=2.6.0; CEN=1.3.16; PEPPOL=3.0.21
CENTRAL=https://repo1.maven.org/maven2

# Git-Stand über die Commit-Kennung festlegen: ein verschobener Tag fällt auf
checkout() { # Repository, Tag, Commit, Ziel
  GIT_LFS_SKIP_SMUDGE=1 git -c advice.detachedHead=false clone -q --depth 1 -b "$2" "https://github.com/$1" "$4"
  [ "$(git -C "$4" rev-parse HEAD)" = "$3" ] || { echo "Unerwarteter Stand von $1 $2" >&2; exit 1; }
}
checkout itplr-kosit/validator-configuration-xrechnung "v$BUNDLE" b436fc4bf05ad501ab5cbb4a53fdffee3d4e18be "$work/conf"
checkout itplr-kosit/xrechnung-schematron "v$RULES" 217c6cbf8ac9a99d780cefb4f044b2c2778d4744 "$work/rules"
checkout ConnectingEurope/eInvoicing-EN16931 "validation-$CEN" b6c9e06a59812fb1a83585da40923b3678a649ad "$work/cen"
checkout OpenPEPPOL/peppol-bis-invoice-3 "$PEPPOL" 5df0eff7c8efafd7c79c0dacce55082d175db759 "$work/peppol"

mkdir -p "$work/jars/kosit" "$work/jars/verapdf"
curl -fsSL --retry 8 --retry-delay 45 -o "$work/jars/kosit/validator-$VALIDATOR-standalone.jar" "$CENTRAL/org/kosit/validator/$VALIDATOR/validator-$VALIDATOR-standalone.jar"
curl -fsSL --retry 8 --retry-delay 45 -o "$work/jars/kosit/schxslt-$SCHXSLT.jar" "$CENTRAL/name/dmaus/schxslt/schxslt/$SCHXSLT/schxslt-$SCHXSLT.jar"
mvn -q -f "$here/verapdf-pom.xml" dependency:copy-dependencies -DincludeScope=runtime -DoutputDirectory="$work/jars/verapdf"
if [ "${UPDATE_CHECKSUMS:-}" = yes ]; then (cd "$work/jars" && find . -name '*.jar' | sort | xargs sha256sum > "$here/SHA256SUMS")
else (cd "$work/jars" && sha256sum -c --quiet "$here/SHA256SUMS" && [ "$(find . -name '*.jar' | wc -l)" = "$(wc -l < "$here/SHA256SUMS")" ]) || { echo "Prüfsumme stimmt nicht" >&2; exit 1; }; fi

# ── Regeln übersetzen; Saxon steckt im eigenständigen Validator ──
jar="$work/jars/kosit/validator-$VALIDATOR-standalone.jar"
mkdir "$work/schxslt" && (cd "$work/schxslt" && jar xf "$work/jars/kosit/schxslt-$SCHXSLT.jar")
pipeline="$(find "$work/schxslt" -path '*2.0/pipeline-for-svrl.xsl')"
saxon() { java -cp "$jar" net.sf.saxon.Transform "$@"; }
repo="$work/repo"; xr="$repo/resources/xrechnung/$XRECHNUNG/xsl"; cii="$repo/resources/cii/16b"
mkdir -p "$xr" "$cii/xsl" "$cii/xsd" "$work/build/schematron/tmp" "$work/build/schematron/cii" "$work/build/bis"
cp "$work/rules/src/validation/schematron/common.sch" "$work/build/schematron/"
sed -e "s/@xr-schematron.version.full@/$RULES/g; s/@xrechnung.version@/$XRECHNUNG/g" "$work/rules/src/validation/schematron/cii/XRechnung-CII-validation.sch" > "$work/build/schematron/tmp/XRechnung-CII-validation.sch"
cp "$work/peppol/rules/sch/"PEPPOL-EN16931-*.sch "$work/build/bis/"
mkdir -p "$work/src"; cp -r "$work/rules/src/xsl" "$work/src/"
saxon -s:"$work/build/schematron/tmp/XRechnung-CII-validation.sch" -xsl:"$work/src/xsl/peppol-into-xr.xsl" -o:"$work/build/schematron/cii/XRechnung-CII-validation.sch" syntax=CII
saxon -s:"$work/build/schematron/cii/XRechnung-CII-validation.sch" -xsl:"$pipeline" -o:"$work/build/xr.xsl"
saxon -s:"$work/build/xr.xsl" -xsl:"$work/conf/src/convert-dynamic-id-to-static.xsl" -o:"$xr/XRechnung-CII-validation.xsl"
saxon -s:"$work/cen/cii/schematron/EN16931-CII-validation.sch" -xsl:"$pipeline" -o:"$cii/xsl/EN16931-CII-validation.xsl"
cp "$work/cen/cii/schema/D16B SCRDM (Subset)/uncoupled clm/CII/uncefact/data/standard/"CrossIndustryInvoice*.xsd "$cii/xsd/"
cp "$work/conf/src/default-report.xsl" "$work/conf/src/xrechnung-report.xsl" "$repo/resources/"
mkdir -p "$repo/resources/xsd"; cp "$work/conf/src/report.xsd" "$repo/resources/xsd/"

spec=urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0
sed -e "s|@build.date@|$BUNDLE|g; s|@cen.spec.id@|urn:cen.eu:en16931:2017|g; s|@cen.rules.version@|$CEN|g; s|@xrechnung.rules.version.full@|$RULES|g; s|@xrechnung.version@|$XRECHNUNG|g" \
  -e "s|@xrechnung.spec.id@|$spec|g; s|@xrechnung.extension.id@|$spec#conformant#urn:xeinkauf.de:kosit:extension:xrechnung_3.0|g; s|@xrechnung.cvd.id@|$spec#compliant#urn:xeinkauf.de:kosit:xrechnung:cvd_0.9|g; s|@xrechnung.cvd.version.major.minor@|0.9|g" \
  -e "s|@cii.version@|D16B|g; s|@[a-z.]*download.url[a-z.]*@|https://github.com/itplr-kosit/validator-configuration-xrechnung|g" "$work/conf/scenarios.xml" > "$work/scenarios-all.xml"
cat > "$work/cii-only.xsl" <<'X'
<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xpath-default-namespace="http://www.xoev.de/de/validator/framework/1/scenarios">
  <xsl:mode on-no-match="shallow-copy"/>
  <xsl:template match="scenario[contains(string-join(.//location), '/ubl/')]"/>
</xsl:stylesheet>
X
saxon -s:"$work/scenarios-all.xml" -xsl:"$work/cii-only.xsl" -o:"$repo/scenarios.xml"

rm -rf "$target/kosit" "$target/verapdf"
mkdir -p "$target/kosit" "$target/verapdf"
cp -r "$repo/." "$target/kosit/"; cp "$jar" "$target/kosit/validator.jar"; cp "$work/jars/verapdf/"*.jar "$target/verapdf/"
cat > "$target/versions.json" <<J
{"validator":"$VALIDATOR","configuration":"XRechnung $XRECHNUNG, Bundle $BUNDLE, nur CII","xrechnungRules":"$RULES","cenRules":"$CEN","verapdf":"$VERAPDF"}
J
echo "Prüfwerkzeuge liegen in $target"
