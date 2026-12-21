# Homebrew formula for the Model Mover command line (template: not published yet).
#
# It installs the package published to npm, so publish to npm first, then fill in `url` and `sha256`
# for that version (see README.md next to this file) and put the formula in a tap, such as
# chrispmonkey/homebrew-tap, as Formula/modelmover.rb. Users then run:
#   brew install chrispmonkey/tap/modelmover
class Modelmover < Formula
  desc "Copy your 3D models between platforms; runs on your computer, keys never leave it"
  homepage "https://github.com/chrispmonkey/modelmover"
  url "https://registry.npmjs.org/modelmover/-/modelmover-1.1.0.tgz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000" # REPLACE: shasum -a 256 of the tarball
  license "Apache-2.0"

  depends_on "node" # Node.js 22 or newer

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  def caveats
    <<~EOS
      Start the app with:
        modelmover
      It opens in your browser. Keys you choose to remember are saved in your Mac's Keychain, and
      the records of what was copied in ~/Library/Application Support/Model Mover.
    EOS
  end

  test do
    assert_match "modelmover: copy your own 3D models", shell_output("#{bin}/modelmover --help")
    # Starting the app needs no key: it listens, prints its link, and is stopped.
    ENV["MODELMOVER_NO_KEYCHAIN"] = "1"
    ENV["MODELMOVER_STATE_DIR"] = testpath/"state"
    port = free_port
    pid = spawn bin/"modelmover", "--no-open", "--port", port.to_s, "--out", (testpath/"out").to_s
    sleep 3
    assert_path_exists testpath/"state/running.json"
  ensure
    Process.kill("TERM", pid) if pid
    Process.wait(pid) if pid
  end
end
