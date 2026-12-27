#!/usr/bin/env bash
# Beschafft die offiziellen Prüfwerkzeuge für E-Rechnungen in festen Versionen und baut daraus ein lokales Prüfverzeichnis:
#   KoSIT Validator (Maven Central), Prüfkonfiguration XRechnung, Schematron-Regeln XRechnung und CEN/EN 16931 (Git), veraPDF (Maven Central).
# Die Regeln werden wie im build.xml der KoSIT-Konfiguration übersetzt, für beide Syntaxen CII und UBL. Die UBL-2.1-Schemas kommen über
# GitHub: die Hilfsschemas aus dem Repository des OASIS-Fachausschusses, Rechnung und Gutschrift aus phax/ph-ubl. Im eigenen Repository liegen nur diese Beschaffung und die Prüfsummen.
# Aufruf: infra/einvoice/fetch-validators.sh [Zielverzeichnis]   (Standard: data/einvoice)   Braucht: bash, git, curl, JDK 17+, Maven
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
target="${1:-$here/../../data/einvoice}"
mkdir -p "$target"; target="$(cd "$target" && pwd)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

VALIDATOR=1.6.3; SCHXSLT=1.10.1; VERAPDF=1.28.2; BUNDLE=2026-08-31; XRECHNUNG=3.0.2; RULES=2.6.0; CEN=1.3.16; PEPPOL=3.0.21
CENTRAL=https://repo1.maven.org/maven2 MIRROR=https://maven-central.storage-download.googleapis.com/maven2
# Lehnt Maven Central wegen zu vieler Abrufe ab, hilft der Spiegel bei Google; die Prüfsummen gelten für beide
jar_from() { curl -fsSL --retry 2 --retry-delay 5 -o "$1" "$CENTRAL/$2" || curl -fsSL --retry 6 --retry-delay 30 -o "$1" "$MIRROR/$2"; }

# Git-Stand über die Commit-Kennung festlegen: ein verschobener Tag fällt auf
checkout() { # Repository, Tag, Commit, Ziel
  GIT_LFS_SKIP_SMUDGE=1 git -c advice.detachedHead=false clone -q --depth 1 -b "$2" "https://github.com/$1" "$4"
  [ "$(git -C "$4" rev-parse HEAD)" = "$3" ] || { echo "Unerwarteter Stand von $1 $2" >&2; exit 1; }
}
checkout itplr-kosit/validator-configuration-xrechnung "v$BUNDLE" b436fc4bf05ad501ab5cbb4a53fdffee3d4e18be "$work/conf"
checkout itplr-kosit/xrechnung-schematron "v$RULES" 217c6cbf8ac9a99d780cefb4f044b2c2778d4744 "$work/rules"
checkout ConnectingEurope/eInvoicing-EN16931 "validation-$CEN" b6c9e06a59812fb1a83585da40923b3678a649ad "$work/cen"
checkout OpenPEPPOL/peppol-bis-invoice-3 "$PEPPOL" 5df0eff7c8efafd7c79c0dacce55082d175db759 "$work/peppol"
part() { # nur einen Ordner eines großen Repositorys holen: Repository, Commit, Ordner, Ziel
  git init -q "$4"; git -C "$4" remote add origin "https://github.com/$1"
  git -C "$4" sparse-checkout set --no-cone "/$3/"
  git -C "$4" fetch -q --depth 1 --filter=blob:none origin "$2"; git -C "$4" -c advice.detachedHead=false checkout -q FETCH_HEAD
}
oasis=utilities/Crane-gc2obdndr/ubl/xsd/common phax=ph-ubl21/src/main/resources/external/schemas/ubl21
part oasis-tcs/ubl a596851617c6cdebb39d1a352adf4338d2069c72 "$oasis" "$work/oasis"
part phax/ph-ubl 66ab9fcd303dba754a56f356e16e147d163b1794 "$phax" "$work/ph-ubl"

mkdir -p "$work/jars/kosit" "$work/jars/verapdf"
jar_from "$work/jars/kosit/validator-$VALIDATOR-standalone.jar" "org/kosit/validator/$VALIDATOR/validator-$VALIDATOR-standalone.jar"
jar_from "$work/jars/kosit/schxslt-$SCHXSLT.jar" "name/dmaus/schxslt/schxslt/$SCHXSLT/schxslt-$SCHXSLT.jar"
mvn -q -f "$here/verapdf-pom.xml" dependency:copy-dependencies -DincludeScope=runtime -DoutputDirectory="$work/jars/verapdf"
if [ "${UPDATE_CHECKSUMS:-}" = yes ]; then (cd "$work/jars" && find . -name '*.jar' | sort | xargs sha256sum > "$here/SHA256SUMS")
else (cd "$work/jars" && sha256sum -c --quiet "$here/SHA256SUMS" && [ "$(find . -name '*.jar' | wc -l)" = "$(wc -l < "$here/SHA256SUMS")" ]) || { echo "Prüfsumme stimmt nicht" >&2; exit 1; }; fi

# ── Regeln übersetzen; Saxon steckt im eigenständigen Validator ──
jar="$work/jars/kosit/validator-$VALIDATOR-standalone.jar"
mkdir "$work/schxslt" && (cd "$work/schxslt" && jar xf "$work/jars/kosit/schxslt-$SCHXSLT.jar")
pipeline="$(find "$work/schxslt" -path '*2.0/pipeline-for-svrl.xsl')"
saxon() { java -cp "$jar" net.sf.saxon.Transform "$@"; }
repo="$work/repo"; xr="$repo/resources/xrechnung/$XRECHNUNG/xsl"; cii="$repo/resources/cii/16b"; ubl="$repo/resources/ubl/2.1"
mkdir -p "$xr" "$cii/xsl" "$cii/xsd" "$work/build/schematron/tmp" "$work/build/schematron/cii" "$work/build/schematron/ubl" "$ubl/xsl" "$ubl/xsd" "$work/build/bis"
cp "$work/rules/src/validation/schematron/common.sch" "$work/build/schematron/"
cp "$work/peppol/rules/sch/"PEPPOL-EN16931-*.sch "$work/build/bis/"
mkdir -p "$work/src"; cp -r "$work/rules/src/xsl" "$work/src/"
# Beide Syntaxen nebeneinander übersetzen
compile() { # Kennung in Großbuchstaben, Ziel der CEN-Regeln
  local low="${1,,}" name="XRechnung-$1-validation"
  sed -e "s/@xr-schematron.version.full@/$RULES/g; s/@xrechnung.version@/$XRECHNUNG/g" "$work/rules/src/validation/schematron/$low/$name.sch" > "$work/build/schematron/tmp/$name.sch"
  saxon -s:"$work/build/schematron/tmp/$name.sch" -xsl:"$work/src/xsl/peppol-into-xr.xsl" -o:"$work/build/schematron/$low/$name.sch" syntax="$1"
  saxon -s:"$work/build/schematron/$low/$name.sch" -xsl:"$pipeline" -o:"$work/build/xr-$low.xsl"
  saxon -s:"$work/build/xr-$low.xsl" -xsl:"$work/conf/src/convert-dynamic-id-to-static.xsl" -o:"$xr/$name.xsl"
  saxon -s:"$work/cen/$low/schematron/EN16931-$1-validation.sch" -xsl:"$pipeline" -o:"$2/xsl/EN16931-$1-validation.xsl"
}
compile CII "$cii" & one=$!; compile UBL "$ubl" & two=$!
wait "$one"; wait "$two"
mkdir -p "$ubl/xsd/maindoc"; cp -r "$work/oasis/$oasis" "$ubl/xsd/"
cp "$work/ph-ubl/$phax/common/"UBL-Common{Aggregate,Basic}Components-2.1.xsd "$ubl/xsd/common/"
cp "$work/ph-ubl/$phax/maindoc/"UBL-{Invoice,CreditNote}-2.1.xsd "$ubl/xsd/maindoc/"
cp "$work/cen/cii/schema/D16B SCRDM (Subset)/uncoupled clm/CII/uncefact/data/standard/"CrossIndustryInvoice*.xsd "$cii/xsd/"
cp "$work/conf/src/default-report.xsl" "$work/conf/src/xrechnung-report.xsl" "$repo/resources/"
mkdir -p "$repo/resources/xsd"; cp "$work/conf/src/report.xsd" "$repo/resources/xsd/"

spec=urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0
sed -e "s|@build.date@|$BUNDLE|g; s|@cen.spec.id@|urn:cen.eu:en16931:2017|g; s|@cen.rules.version@|$CEN|g; s|@xrechnung.rules.version.full@|$RULES|g; s|@xrechnung.version@|$XRECHNUNG|g" \
  -e "s|@xrechnung.spec.id@|$spec|g; s|@xrechnung.extension.id@|$spec#conformant#urn:xeinkauf.de:kosit:extension:xrechnung_3.0|g; s|@xrechnung.cvd.id@|$spec#compliant#urn:xeinkauf.de:kosit:xrechnung:cvd_0.9|g; s|@xrechnung.cvd.version.major.minor@|0.9|g" \
  -e "s|@cii.version@|D16B|g; s|@ubl.version@|2.1|g; s|@[a-z.]*download.url[a-z.]*@|https://github.com/itplr-kosit/validator-configuration-xrechnung|g" "$work/conf/scenarios.xml" > "$repo/scenarios.xml"
rm -rf "$target/kosit" "$target/verapdf"
mkdir -p "$target/kosit" "$target/verapdf"
cp -r "$repo/." "$target/kosit/"; cp "$jar" "$target/kosit/validator.jar"; cp "$work/jars/verapdf/"*.jar "$target/verapdf/"
cat > "$target/versions.json" <<J
{"validator":"$VALIDATOR","configuration":"XRechnung $XRECHNUNG, Bundle $BUNDLE, CII und UBL","xrechnungRules":"$RULES","cenRules":"$CEN","verapdf":"$VERAPDF"}
J
echo "Prüfwerkzeuge liegen in $target"
