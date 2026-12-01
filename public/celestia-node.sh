#!/bin/bash

echo "        _        _   _                       _     "
echo " __ ___| |___ __| |_(_)__ _ ___ _ _  ___  __| |___ "
echo "/ _/ -_) / -_|_-<  _| / _\` |___| ' \\/ _ \\/ _\` / -_)"
echo "\\__\\___|_\\___/__/\__|_\\__,_|   |_||_\\___/\\__,_\\___|"
echo "                                                    "

LOGFILE="$HOME/celestia-node-temp/logfile.log"
TEMP_DIR="$HOME/celestia-node-temp"

usage() {
    echo "Usage: $0 -v <version>" >&2
    echo "Example: $0 -v v0.36.0" >&2
    echo "Example: $0 -v v0.36.0-mocha" >&2
}

while getopts "v:" opt; do
  case $opt in
    v) USER_VERSION="$OPTARG"
    ;;
    \?) echo "Invalid option -$OPTARG" >&2
        usage
        exit 1
    ;;
  esac
done

# releases/latest is the Mainnet Beta tag and skips Mocha pre-releases.
if [ -z "${USER_VERSION:-}" ]; then
    usage
    exit 1
fi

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

VERSION="$USER_VERSION"
echo "Using specified version: $VERSION" | tee -a "$LOGFILE"

if [[ ! $VERSION =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]]; then
    echo "Invalid version format: $VERSION" | tee -a "$LOGFILE"
    echo "Version should start with vX.X.X (e.g., v0.36.0 or v0.36.0-mocha)" | tee -a "$LOGFILE"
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
URL="https://github.com/celestiaorg/celestia-node/releases/download/$VERSION/celestia-node_$PLATFORM.tar.gz"

if [[ ! $URL =~ ^https://github.com/celestiaorg/celestia-node/releases/download/[^/]+/celestia-node_[^/]+.tar.gz$ ]]; then
    echo "Invalid URL: $URL. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

echo "Downloading from: $URL" | tee -a "$LOGFILE"

if ! curl -L "$URL" -o "celestia-node_$PLATFORM.tar.gz" >> "$LOGFILE" 2>&1; then
    echo "Download failed. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

# Detect if running on macOS and use appropriate command for checksum
if [ "$OS" = "Darwin" ]; then
    CALCULATED_CHECKSUM=$(shasum -a 256 "celestia-node_$PLATFORM.tar.gz" | awk '{print $1}')
else
    CALCULATED_CHECKSUM=$(sha256sum "celestia-node_$PLATFORM.tar.gz" | awk '{print $1}')
fi

if ! curl -L "https://github.com/celestiaorg/celestia-node/releases/download/$VERSION/checksums.txt" -o "checksums.txt" >> "$LOGFILE" 2>&1; then
    echo "Failed to download checksums. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

EXPECTED_CHECKSUM=$(grep "celestia-node_$PLATFORM.tar.gz" checksums.txt | awk '{print $1}')

if [ "$CALCULATED_CHECKSUM" != "$EXPECTED_CHECKSUM" ]; then
    echo "Checksum verification failed. Expected: $EXPECTED_CHECKSUM, but got: $CALCULATED_CHECKSUM. Exiting." | tee -a "$LOGFILE"
    exit 1
else
    echo "Checksum verification successful." | tee -a "$LOGFILE"
fi

if ! tar -xzf "celestia-node_$PLATFORM.tar.gz" >> "$LOGFILE" 2>&1; then
    echo "Extraction failed. Exiting." | tee -a "$LOGFILE"
    exit 1
fi

echo "Binary extracted to: $TEMP_DIR" | tee -a "$LOGFILE"

rm "celestia-node_$PLATFORM.tar.gz"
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
    echo "Where would you like to install the celestia binary?"
    echo "1) $GOBIN_LABEL ($GOBIN) [Recommended]"
    echo "2) System bin directory (/usr/local/bin)"
    echo "3) Keep in current directory ($TEMP_DIR)"
else
    echo "Go is not installed. Where would you like to install the celestia binary?"
    echo "1) System bin directory (/usr/local/bin) [Recommended]"
    echo "2) Keep in current directory ($TEMP_DIR)"
fi

read -p "Enter your choice: " -n 1 -r
echo

if [ "$HAS_GO" = true ]; then
    case $REPLY in
        1)
            mkdir -p "$GOBIN"
            mv "$TEMP_DIR/celestia" "$GOBIN/"
            chmod +x "$GOBIN/celestia"
            echo "Binary moved to $GOBIN" | tee -a "$LOGFILE"
            ln -s "$GOBIN/celestia" "$TEMP_DIR/celestia"
            echo "Symbolic link created in $TEMP_DIR" | tee -a "$LOGFILE"
            echo ""
            if [[ ":$PATH:" != *":$GOBIN:"* ]]; then
                echo "NOTE: $GOBIN is not in your PATH. You may want to add it by adding this line to your ~/.bashrc or ~/.zshrc:"
                echo "export PATH=\$PATH:$GOBIN"
                echo ""
            fi
            echo "You can now run celestia from anywhere (if $GOBIN is in your PATH)." | tee -a "$LOGFILE"
            ;;
        2)
            sudo mv "$TEMP_DIR/celestia" /usr/local/bin/
            echo "Binary moved to /usr/local/bin" | tee -a "$LOGFILE"
            ln -s /usr/local/bin/celestia "$TEMP_DIR/celestia"
            echo "Symbolic link created in $TEMP_DIR" | tee -a "$LOGFILE"
            echo ""
            echo "You can now run celestia from anywhere." | tee -a "$LOGFILE"
            ;;
        3)
            chmod +x "$TEMP_DIR/celestia"
            echo "Binary kept in $TEMP_DIR" | tee -a "$LOGFILE"
            echo "You can run celestia from this directory using ./celestia" | tee -a "$LOGFILE"
            ;;
        *)
            echo ""
            echo "Invalid choice. The binary remains in $TEMP_DIR" | tee -a "$LOGFILE"
            chmod +x "$TEMP_DIR/celestia"
            echo "You can run celestia from this directory using ./celestia" | tee -a "$LOGFILE"
            ;;
    esac
else
    case $REPLY in
        1)
            sudo mv "$TEMP_DIR/celestia" /usr/local/bin/
            echo "Binary moved to /usr/local/bin" | tee -a "$LOGFILE"
            ln -s /usr/local/bin/celestia "$TEMP_DIR/celestia"
            echo "Symbolic link created in $TEMP_DIR" | tee -a "$LOGFILE"
            echo ""
            echo "You can now run celestia from anywhere." | tee -a "$LOGFILE"
            ;;
        2)
            chmod +x "$TEMP_DIR/celestia"
            echo "Binary kept in $TEMP_DIR" | tee -a "$LOGFILE"
            echo "You can run celestia from this directory using ./celestia" | tee -a "$LOGFILE"
            ;;
        *)
            echo ""
            echo "Invalid choice. The binary remains in $TEMP_DIR" | tee -a "$LOGFILE"
            chmod +x "$TEMP_DIR/celestia"
            echo "You can run celestia from this directory using ./celestia" | tee -a "$LOGFILE"
            ;;
    esac
fi

echo ""
echo "To check its version and see the menu, execute the following command:" | tee -a "$LOGFILE"
if [ "$HAS_GO" = true ]; then
    case $REPLY in
        1)
            echo "celestia version && celestia --help" | tee -a "$LOGFILE"
            ;;
        2)
            echo "celestia version && celestia --help" | tee -a "$LOGFILE"
            ;;
        3)
            echo "$TEMP_DIR/celestia version && $TEMP_DIR/celestia --help" | tee -a "$LOGFILE"
            ;;
        *)
            echo "$TEMP_DIR/celestia version && $TEMP_DIR/celestia --help" | tee -a "$LOGFILE"
            ;;
    esac
else
    case $REPLY in
        1)
            echo "celestia version && celestia --help" | tee -a "$LOGFILE"
            ;;
        2)
            echo "$TEMP_DIR/celestia version && $TEMP_DIR/celestia --help" | tee -a "$LOGFILE"
            ;;
        *)
            echo "$TEMP_DIR/celestia version && $TEMP_DIR/celestia --help" | tee -a "$LOGFILE"
            ;;
    esac
fi
