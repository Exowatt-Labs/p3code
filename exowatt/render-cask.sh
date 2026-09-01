#!/bin/sh
# Renders the Homebrew cask for a given release version and DMG sha256.
# Usage: render-cask.sh <version> <sha256>
set -eu

VERSION="$1"
SHA256="$2"

cat <<EOF
require_relative "../lib/private_strategy"

cask "t3-code-exowatt" do
  version "${VERSION}"
  sha256 "${SHA256}"

  url "https://github.com/Exowatt-Labs/t3code/releases/download/v#{version}/T3-Code-Exowatt-#{version}-arm64.dmg",
      using: GitHubPrivateReleaseDownloadStrategy
  name "T3 Code (Exowatt)"
  desc "Exowatt internal build of T3 Code (upstream stable + Exowatt patch stack)"
  homepage "https://github.com/Exowatt-Labs/t3code"

  # Unsigned upstream builds carry the "(Alpha)" product name.
  app "T3 Code (Alpha).app", target: "T3 Code Exowatt.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/T3 Code Exowatt.app"],
                   sudo: false
  end

  caveats <<~CAVEATS
    Internal unsigned build. Requires HOMEBREW_GITHUB_API_TOKEN with access to
    Exowatt-Labs/t3code to download (e.g. export HOMEBREW_GITHUB_API_TOKEN=\$(gh auth token)).
  CAVEATS
end
EOF
