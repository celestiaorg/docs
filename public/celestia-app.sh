#!/bin/bash

echo "          __        __  _                       "
echo " _______ / /__ ___ / /_(_)__ ________ ____  ___ "
echo "/ __/ -_) / -_|_-</ __/ / _ \`/___/ _ \`/ _ \/ _ \\"
echo "\\__/\\__/_/\\__/___/\\__/_/\\_,_/    \\_,_/ .__/ .__/"
echo "                                    /_/  /_/    "
echo ""

LOGFILE="$HOME/celestia-app-temp/logfile.log"
TEMP_DIR="$HOME/celestia-app-temp"

while getopts "v:" opt; do
  case $opt in
    v) USER_VERSION="$OPTARG"
    ;;
    \?) echo "Invalid option -$OPTARG" >&2
        echo "Usage: $0 [-v version]"
        echo "Example: $0 -v v11.0.0"
        exit 1
    ;;
  esac
done

if [ -d "$TEMP_DIR" ]; then
    read -p "Directory $TEMP_DIR exists. Do you want to clear it out? (y/n) " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]
    then
        rm -rf "$TEMP_DIR"
        echo "Directory $TEMP_DIR has been removed."
    fi
fi

mkdir -p "$TEMP_DIR"
touch "$LOGFILE"

echo "Log file is located at: $LOGFILE" | tee -a "$LOGFILE"

cd "$TEMP_DIR" || exit 1
echo "Working from temporary directory: $TEMP_DIR" | tee -a "$LOGFILE"

if [ -n "$USER_VERSION" ]; then
  VERSION="$USER_VERSION"
  echo "Using specified version: $VERSION" | tee -a "$LOGFILE"
else
  # The consensus install page calls this script with no -v ("Install latest version").
  # GitHub releases/latest is the Mainnet Beta tag and skips Mocha pre-releases.
  VERSION=$(curl -s "https://api.github.com/repos/celestiaorg/celestia-app/releases/latest" | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')

  if [ -z "$VERSION" ]; then
      echo "Failed to fetch the latest version. Exiting." | tee -a "$LOGFILE"
      exit 1
  fi
  echo "Using latest version: $VERSION" | tee -a "$LOGFILE"
fi

if [[ ! $VERSION =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]]; then
    echo "Invalid version format: $VERSION" | tee -a "$LOGFILE"
    echo "Version should start with vX.X.X (e.g., v11.0.0 or v11.0.0-mocha)" | tee -a "$LOGFILE"
    exit 1
fi

OS=$(uname -s)
ARCH=$(uname -m)

case $ARCH in
    x86_64)
        ARCH="x86_64"
        ;;
    aarch64|arm64)
        ARCH="arm64"
        ;;
    *)
        echo "Unsupported architecture: $ARCH. Exiting." | tee -a "$LOGFILE"
        exit 1
        ;;
esac

case $OS in
    Linux|Darwin)
        ;;
    *)
        echo "Unsupported operating system: $OS. Exiting." | tee -a "$LOGFILE"
        exit 1
        ;;
esac

PLATFORM="${OS}_${ARCH}"
URL="https://github.com/celestiaorg/celestia-app/releases/download/$VERSION/celestia-app_$PLATFORM.tar.gz"

if [[ ! $URL =~ ^https://github.com/celestiaorg/celestia-app/releases/download/[^/]+/celestia-app_[^/]+.tar.gz$ ]]; then
    echo "Invalid URL: $URL. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

echo "Downloading from: $URL" | tee -a "$LOGFILE"

if ! curl -L "$URL" -o "celestia-app_$PLATFORM.tar.gz" >> "$LOGFILE" 2>&1; then
    echo "Download failed. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

# Detect if running on macOS and use appropriate command for checksum
if [ "$OS" = "Darwin" ]; then
    CALCULATED_CHECKSUM=$(shasum -a 256 "celestia-app_$PLATFORM.tar.gz" | awk '{print $1}')
else
    CALCULATED_CHECKSUM=$(sha256sum "celestia-app_$PLATFORM.tar.gz" | awk '{print $1}')
fi

if ! curl -L "https://github.com/celestiaorg/celestia-app/releases/download/$VERSION/checksums.txt" -o "checksums.txt" >> "$LOGFILE" 2>&1; then
    echo "Failed to download checksums. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

EXPECTED_CHECKSUM=$(grep "celestia-app_$PLATFORM.tar.gz" checksums.txt | awk '{print $1}')

if [ "$CALCULATED_CHECKSUM" != "$EXPECTED_CHECKSUM" ]; then
    echo "Checksum verification failed. Expected: $EXPECTED_CHECKSUM, but got: $CALCULATED_CHECKSUM. Exiting." | tee -a "$LOGFILE"
    exit 1
else
    echo "Checksum verification successful." | tee -a "$LOGFILE"
fi

if ! tar -xzf "celestia-app_$PLATFORM.tar.gz" >> "$LOGFILE" 2>&1; then
    echo "Extraction failed. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

echo "Binary extracted to: $TEMP_DIR" | tee -a "$LOGFILE"

rm "celestia-app_$PLATFORM.tar.gz"
rm "checksums.txt"

echo "Temporary files cleaned up." | tee -a "$LOGFILE"

if command -v go >/dev/null 2>&1; then
    GOBIN=$(go env GOBIN)
    GOBIN_LABEL="Go bin directory"

    # Honor an explicitly configured GOPATH before falling back to Homebrew's
    # bin directory. Homebrew leaves GOBIN unset and defaults GOPATH to
    # $HOME/go, which may not be in PATH.
    if [ -z "$GOBIN" ] && [ -z "$GOPATH" ] && command -v brew >/dev/null 2>&1; then
        HOMEBREW_PREFIX=$(brew --prefix 2>/dev/null)
        if [ -n "$HOMEBREW_PREFIX" ] && [ "$(command -v go)" = "$HOMEBREW_PREFIX/bin/go" ]; then
            GOBIN="$HOMEBREW_PREFIX/bin"
            GOBIN_LABEL="Homebrew bin directory"
        fi
    fi

    if [ -z "$GOBIN" ]; then
        GOPATH=${GOPATH:-$(go env GOPATH)}
        GOBIN="$GOPATH/bin"
    fi
    HAS_GO=true
else
    HAS_GO=false
fi

echo ""
if [ "$HAS_GO" = true ]; then
    echo "Where would you like to install the celestia-appd binary?"
    echo "1) $GOBIN_LABEL ($GOBIN) [Recommended]"
    echo "2) System bin directory (/usr/local/bin)"
    echo "3) Keep in current directory ($TEMP_DIR)"
else
    echo "Go is not installed. Where would you like to install the celestia-appd binary?"
    echo "1) System bin directory (/usr/local/bin) [Recommended]"
    echo "2) Keep in current directory ($TEMP_DIR)"
fi

read -p "Enter your choice: " -n 1 -r
echo

if [ "$HAS_GO" = true ]; then
    case $REPLY in
        1)
            mkdir -p "$GOBIN"
            mv "$TEMP_DIR/celestia-appd" "$GOBIN/"
            chmod +x "$GOBIN/celestia-appd"
            echo "Binary moved to $GOBIN" | tee -a "$LOGFILE"
            ln -s "$GOBIN/celestia-appd" "$TEMP_DIR/celestia-appd"
            echo "Symbolic link created in $TEMP_DIR" | tee -a "$LOGFILE"
            echo ""
            if [[ ":$PATH:" != *":$GOBIN:"* ]]; then
                echo "NOTE: $GOBIN is not in your PATH. You may want to add it by adding this line to your ~/.bashrc or ~/.zshrc:"
                echo "export PATH=\$PATH:$GOBIN"
                echo ""
            fi
            echo "You can now run celestia-appd from anywhere (if $GOBIN is in your PATH)." | tee -a "$LOGFILE"
            ;;
        2)
            sudo mv "$TEMP_DIR/celestia-appd" /usr/local/bin/
            echo "Binary moved to /usr/local/bin" | tee -a "$LOGFILE"
            ln -s /usr/local/bin/celestia-appd "$TEMP_DIR/celestia-appd"
            echo "Symbolic link created in $TEMP_DIR" | tee -a "$LOGFILE"
            echo ""
            echo "You can now run celestia-appd from anywhere." | tee -a "$LOGFILE"
            ;;
        3)
            chmod +x "$TEMP_DIR/celestia-appd"
            echo "Binary kept in $TEMP_DIR" | tee -a "$LOGFILE"
            echo "You can run celestia-appd from this directory using ./celestia-appd" | tee -a "$LOGFILE"
            ;;
        *)
            echo ""
            echo "Invalid choice. The binary remains in $TEMP_DIR" | tee -a "$LOGFILE"
            chmod +x "$TEMP_DIR/celestia-appd"
            echo "You can run celestia-appd from this directory using ./celestia-appd" | tee -a "$LOGFILE"
            ;;
    esac
else
    case $REPLY in
        1)
            sudo mv "$TEMP_DIR/celestia-appd" /usr/local/bin/
            echo "Binary moved to /usr/local/bin" | tee -a "$LOGFILE"
            ln -s /usr/local/bin/celestia-appd "$TEMP_DIR/celestia-appd"
            echo "Symbolic link created in $TEMP_DIR" | tee -a "$LOGFILE"
            echo ""
            echo "You can now run celestia-appd from anywhere." | tee -a "$LOGFILE"
            ;;
        2)
            chmod +x "$TEMP_DIR/celestia-appd"
            echo "Binary kept in $TEMP_DIR" | tee -a "$LOGFILE"
            echo "You can run celestia-appd from this directory using ./celestia-appd" | tee -a "$LOGFILE"
            ;;
        *)
            echo ""
            echo "Invalid choice. The binary remains in $TEMP_DIR" | tee -a "$LOGFILE"
            chmod +x "$TEMP_DIR/celestia-appd"
            echo "You can run celestia-appd from this directory using ./celestia-appd" | tee -a "$LOGFILE"
            ;;
    esac
fi

echo ""
echo "To check its version and see the menu, execute the following command:" | tee -a "$LOGFILE"
if [ "$HAS_GO" = true ]; then
    case $REPLY in
        1)
            echo "celestia-appd version && celestia-appd --help" | tee -a "$LOGFILE"
            ;;
        2)
            echo "celestia-appd version && celestia-appd --help" | tee -a "$LOGFILE"
            ;;
        3)
            echo "$TEMP_DIR/celestia-appd version && $TEMP_DIR/celestia-appd --help" | tee -a "$LOGFILE"
            ;;
        *)
            echo "$TEMP_DIR/celestia-appd version && $TEMP_DIR/celestia-appd --help" | tee -a "$LOGFILE"
            ;;
    esac
else
    case $REPLY in
        1)
            echo "celestia-appd version && celestia-appd --help" | tee -a "$LOGFILE"
            ;;
        2)
            echo "$TEMP_DIR/celestia-appd version && $TEMP_DIR/celestia-appd --help" | tee -a "$LOGFILE"
            ;;
        *)
            echo "$TEMP_DIR/celestia-appd version && $TEMP_DIR/celestia-appd --help" | tee -a "$LOGFILE"
            ;;
    esac
fi
