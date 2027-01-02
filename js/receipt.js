// Payment receipts as a PDF, for pages/enrolment-detail.html. The lines
// come from the API (describeReceipt in server/src/lib/payments.js).
(function () {
  const JSPDF_URL = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js';
  const JSPDF_HASH = 'sha384-en/ztfPSRkGfME4KIm05joYXynqzUgbsG5nMrj/xEFAHXkeZfO3yMK8QQ+mP7p1/';
  const FONT = 'Arial, Helvetica, sans-serif';

  let jsPdfReady = null;
  function loadJsPdf() {
    jsPdfReady ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = JSPDF_URL;
      script.integrity = JSPDF_HASH;
      script.crossOrigin = 'anonymous';
      script.onload = () => resolve(window.jspdf.jsPDF);
      script.onerror = () => {
        jsPdfReady = null; // so that a second click tries again
        reject(new Error('jsPDF did not load'));
      };
      document.head.append(script);
    });
    return jsPdfReady;
  }

  const loadLogo = () => new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = '../images/logo-200.png';
  });

  // Splits text into lines that fit, breaking a very long word if needed.
  function wrap(ctx, text, maxWidth) {
    const lines = [''];
    for (const word of String(text).split(/\s+/)) {
      const joined = `${lines.at(-1)} ${word}`.trim();
      if (ctx.measureText(joined).width <= maxWidth) {
        lines[lines.length - 1] = joined;
        continue;
      }
      if (lines.at(-1)) lines.push('');
      for (const letter of word) {
        if (ctx.measureText(lines.at(-1) + letter).width > maxWidth) lines.push('');
        lines[lines.length - 1] += letter;
      }
    }
    return lines;
  }

  // Drawn as a picture, because the fonts built into PDFs lack some
  // letters that names contain. A4 at 150 dots per inch.
  async function draw(receipt) {
    const canvas = document.createElement('canvas');
    canvas.width = 1240;
    canvas.height = 1754;
    const ctx = canvas.getContext('2d');
    const left = 110;
    const right = canvas.width - left;
    const text = (value, x, y, font, color, align = 'left') => {
      ctx.font = `${font} ${FONT}`;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.fillText(value, x, y);
    };

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#5624D0';
    ctx.fillRect(0, 0, canvas.width, 18);

    const logo = await loadLogo();
    if (logo) ctx.drawImage(logo, left, 90, 120, 120 * (logo.height / logo.width));
    text('ResearchBridge Consulting Ltd', left + 150, 135, 'bold 34px', '#1A1A2E');
    text('Kigali, Rwanda', left + 150, 175, '24px', '#5A6A85');
    text('info@researchbridgeconsulting.com', left + 150, 208, '24px', '#5A6A85');

    text('Payment receipt', left, 360, 'bold 56px', '#1A1A2E');

    let y = 450;
    for (const [label, value] of receipt.lines) {
      const isAmount = label === 'Amount received';
      const font = isAmount ? 'bold 40px' : 'bold 27px';
      ctx.font = `${font} ${FONT}`;
      const lines = wrap(ctx, value, right - left - 320);
      const height = lines.length * 42 + 36;
      if (isAmount) {
        ctx.fillStyle = '#F3EEFC';
        ctx.fillRect(left - 24, y - 8, right - left + 48, height + 16);
      }
      text(label, left, y + 42, '27px', '#5A6A85');
      lines.forEach((line, i) => text(line, left + 320, y + 44 + i * 42, font, '#1A1A2E'));
      y += height;
      if (!isAmount) {
        ctx.fillStyle = '#DDD8E8';
        ctx.fillRect(left, y, right - left, 2);
      }
      y += 14;
    }

    text('Thank you. We confirm that we have received this payment.', left, y + 80, '26px', '#1A1A2E');
    text(`Questions about receipt ${receipt.number}? Email info@researchbridgeconsulting.com`, left, canvas.height - 100, '22px', '#5A6A85');
    return canvas;
  }

  window.rbcDownloadReceipt = async (receipt) => {
    const [JsPdf, canvas] = await Promise.all([loadJsPdf(), draw(receipt)]);
    const pdf = new JsPdf({ unit: 'mm', format: 'a4' });
    pdf.setProperties({ title: `Receipt ${receipt.number}` });
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297);
    pdf.save(`receipt-${receipt.number}.pdf`);
  };
})();
