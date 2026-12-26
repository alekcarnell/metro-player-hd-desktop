# On an upgrade, the old package's clean-up runs after the new one is installed and takes the
# metro-player command with it. This runs after that, and puts it back.
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --install /usr/bin/metro-player metro-player '/opt/Metro Player/metro-player' 100 || true
else
    ln -sf '/opt/Metro Player/metro-player' /usr/bin/metro-player || true
fi
