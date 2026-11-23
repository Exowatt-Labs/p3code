#!/bin/sh
# Renders the Homebrew cask for a given release version and DMG sha256.
# Usage: render-cask.sh <version> <sha256> [phi-version] [signed]
# The optional Phi version (exowatt/check-phi-floor.mjs --print) lands in the
# caveats so `brew install`/`upgrade` says which Phi this build is made for.
# signed=true (a Developer ID signed, notarized build) drops the quarantine strip
# that an unsigned build needs to open at all.
set -eu

VERSION="$1"
SHA256="$2"
PHI_VERSION="${3:-}"
SIGNED="${4:-false}"
PHI_CAVEAT=""
if [ -n "${PHI_VERSION}" ]; then
  PHI_CAVEAT="
    Built for Phi v${PHI_VERSION}. An older Phi is updated automatically on launch;
    nothing to do by hand."
fi

if [ "${SIGNED}" = true ]; then
  BUILD_KIND="Internal build, notarized by Apple"
  POSTFLIGHT=""
else
  BUILD_KIND="Internal unsigned build"
  POSTFLIGHT='
  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/P3 Code.app"],
                   sudo: false
  end
'
fi

cat <<EOF
require_relative "../lib/private_strategy"

cask "p3-code" do
  version "${VERSION}"
  sha256 "${SHA256}"

  url "https://github.com/Exowatt-Labs/p3code/releases/download/v#{version}/P3-Code-#{version}-arm64.dmg",
      using: GitHubPrivateReleaseDownloadStrategy
  name "P3 Code"
  desc "Exowatt internal P3 Code build (upstream stable + Exowatt patch stack)"
  homepage "https://github.com/Exowatt-Labs/p3code"

  app "P3 Code.app"
${POSTFLIGHT}
  caveats <<~CAVEATS
    ${BUILD_KIND}. Requires HOMEBREW_GITHUB_API_TOKEN with access to
    Exowatt-Labs/p3code to download (e.g. export HOMEBREW_GITHUB_API_TOKEN=\$(gh auth token)).${PHI_CAVEAT}
  CAVEATS
end
EOF
