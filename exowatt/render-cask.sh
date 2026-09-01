#!/bin/sh
# Renders the Homebrew cask for a given release version and DMG sha256.
# Usage: render-cask.sh <version> <sha256>
set -eu

VERSION="$1"
SHA256="$2"

cat <<EOF
require_relative "../lib/private_strategy"

cask "p3-code" do
  version "${VERSION}"
  sha256 "${SHA256}"

  url "https://github.com/Exowatt-Labs/p3code/releases/download/v#{version}/P3-Code-#{version}-arm64.dmg",
      using: GitHubPrivateReleaseDownloadStrategy
  name "P3 Code"
  desc "Exowatt internal build of T3 Code (upstream stable + Exowatt patch stack)"
  homepage "https://github.com/Exowatt-Labs/p3code"

  app "P3 Code.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/P3 Code.app"],
                   sudo: false
  end

  caveats <<~CAVEATS
    Internal unsigned build. Requires HOMEBREW_GITHUB_API_TOKEN with access to
    Exowatt-Labs/p3code to download (e.g. export HOMEBREW_GITHUB_API_TOKEN=\$(gh auth token)).
  CAVEATS
end
EOF
