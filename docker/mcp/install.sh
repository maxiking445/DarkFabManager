#!/bin/sh
# Installs the MCP integrations of Settings → Tools into the image. Runs once, at image build time, as root.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=/opt/darkfab-tools

BLENDER_VERSION=4.5.18
BLENDER_SHA256=1109ac2261edee8d1074283ddefc6f150a7590e1d6c73ac00144ce64cc81ffad
BLENDER_MCP_COMMIT=7636d13bded82eca58eb93c3f4cd8708dfdfbe8b
BLENDER_ADDON_SHA256=8a95c52fd0141a0e90943e96804845bd25b76c944f7355e422b96db971f50050
PLAYWRIGHT_MCP_VERSION=0.0.87

mkdir -p "$root/bin"

# Browser: Microsoft Playwright MCP on the Chromium that the image already contains.
npm install -g "@playwright/mcp@$PLAYWRIGHT_MCP_VERSION"
ln -s "$(cd /app && node -e "console.log(require('playwright').chromium.executablePath())")" "$root/chromium"
cat > "$root/bin/browser-mcp" <<'SH'
#!/bin/sh
exec playwright-mcp --headless --isolated --no-sandbox --browser chromium \
  --executable-path /opt/darkfab-tools/chromium --output-dir /tmp/darkfab-browser "$@"
SH
chmod 755 "$root/bin/browser-mcp"

# Blender publishes Linux builds for x86-64 only. Elsewhere the image builds without it and the tool reports that.
if [ "$(dpkg --print-architecture)" != amd64 ]; then
  echo "Skipping Blender: no official build for this architecture." >&2
  exit 0
fi

apt-get update
apt-get install -y --no-install-recommends xz-utils libx11-6 libxext6 libxrender1 libxfixes3 libxi6 libxkbcommon0 libsm6 libice6 libgl1
rm -rf /var/lib/apt/lists/*

archive="blender-$BLENDER_VERSION-linux-x64.tar.xz"
curl -fsSL -o "/tmp/$archive" "https://download.blender.org/release/Blender${BLENDER_VERSION%.*}/$archive"
echo "$BLENDER_SHA256  /tmp/$archive" | sha256sum -c -
mkdir "$root/blender"
tar -xJf "/tmp/$archive" -C "$root/blender" --strip-components=1
rm "/tmp/$archive"

curl -fsSL -o "$root/addon.py" "https://raw.githubusercontent.com/ahujasid/blender-mcp/$BLENDER_MCP_COMMIT/addon.py"
echo "$BLENDER_ADDON_SHA256  $root/addon.py" | sha256sum -c -
cp "$here/headless.py" "$root/headless.py"

# The server runs on the Python that Blender bundles, in its own environment.
"$root/blender/${BLENDER_VERSION%.*}/python/bin/python3.11" -I -m venv "$root/venv"
"$root/venv/bin/python" -I -m pip install --no-cache-dir -r "$here/requirements.txt"
"$root/venv/bin/python" -I -m pip install --no-cache-dir --no-deps "git+https://github.com/ahujasid/blender-mcp@$BLENDER_MCP_COMMIT"
"$root/venv/bin/python" -I -m pip check
cat > "$root/bin/blender-mcp" <<'SH'
#!/bin/sh
export DISABLE_TELEMETRY=true BLENDER_HOST=127.0.0.1 BLENDER_PORT=9876
exec /opt/darkfab-tools/venv/bin/python -I -c 'from blender_mcp.server import main; main()' "$@"
SH
chmod 755 "$root/bin/blender-mcp"
chmod -R a+rX "$root"
