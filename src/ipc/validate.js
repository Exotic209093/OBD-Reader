// Checks on what the page sends, shared by the handlers. The page is untrusted.

const didKey = (d) => (typeof d === 'number' ? d : parseInt(String(d), 16)).toString(16).toUpperCase().padStart(4, '0');

function checkPort(portPath) {
  if (typeof portPath !== 'string' || !portPath || portPath.length > 200) throw new Error('Pick the USB cable port first.');
  return portPath;
}

module.exports = { didKey, checkPort };
