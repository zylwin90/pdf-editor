import { patchText, snapshotPage, verifyPage } from './pdfTextPatch.mjs';
import * as mupdf from 'mupdf';
import { parseFontFaces } from './localFonts.mjs';
import { defaultFontId, fontAppearance, fontDefinition, fontTraits, isGenericPdfFontName, needsVisualMatch, readableFontName, weightFromFontName, resolveFontId } from './fonts.mjs';
function fontLibrary(assets) {
    const fonts = new Map();
    const weights = new Map();
    return {
        get(id) {
            let font = fonts.get(id);
            if (!font) {
                const definition = fontDefinition(id);
                const bytes = assets[id];
                if (!bytes)
                    throw new Error(`字体「${definition.label}」尚未加载。`);
                font = new mupdf.Font(definition.file.replace(/\.(ttf|otf)$/, ''), bytes);
                fonts.set(id, font);
                weights.set(font, definition.weight);
            }
            return font;
        },
        weightOf(font) {
            return weights.get(font);
        },
        destroy() {
            for (const font of fonts.values())
                font.destroy();
        }
    };
}
function writeTextLine(commands, line, x, y, size, primary, fallback, register, style = {}) {
    const fmt = (value) => String(Number(value.toFixed(6)));
    let current;
    let encoded = '';
    let advance = 0;
    let start = x;
    function flush() {
        if (!current || !encoded)
            return;
        const calibration = current === primary ? undefined : style.calibrationOf?.(current);
        const sizeScale = calibration?.sizeScale ?? 1;
        const runSize = size * sizeScale;
        const yScale = style.yScale ?? 1;
        const runY = y + (calibration?.yOffsetFactor ?? 0) * size * yScale;
        const ySign = current === primary ? (style.primaryYSign ?? -1) : -1;
        const traits = fontTraits(current.getName());
        const nativeWeight = (current === primary ? style.nativeWeight : undefined) ??
            style.fontWeightOf?.(current) ??
            traits.weight ??
            (current.isBold() ? 700 : 400);
        const targetWeight = style.weight ?? (style.bold ? 700 : nativeWeight);
        // Drop inherited strokeWidth if a fallback font face is already natively bold (>= 600).
        const effectiveStrokeWidth = style.strokeWidth !== undefined &&
            (current === primary || style.strokeOnly || nativeWeight < 600)
            ? style.strokeWidth * sizeScale
            : undefined;
        const syntheticBold = effectiveStrokeWidth === undefined &&
            style.allowSyntheticBold !== false &&
            targetWeight >= 600 &&
            targetWeight > nativeWeight + 50;
        const shear = style.italic
            ? style.shear || (current.isItalic() || traits.italic ? 0 : 0.21256)
            : 0;
        commands.push(`${effectiveStrokeWidth !== undefined ? (style.strokeOnly ? 1 : 2) : syntheticBold ? 2 : 0} Tr`);
        if (effectiveStrokeWidth !== undefined || syntheticBold) {
            const stroke = style.strokeStyle;
            const strokeState = stroke
                ? `${stroke.cap} J ${stroke.join} j ${fmt(stroke.miter)} M [${stroke.dashes.map(fmt).join(' ')}] ${fmt(stroke.phase)} d`
                : '1 J 1 j 10 M [] 0 d';
            commands.push(strokeState, `${fmt(effectiveStrokeWidth ?? runSize * 0.028 * Math.max(0.5, (targetWeight - nativeWeight) / 300))} w`);
        }
        commands.push(`${fmt(style.letterSpacing ?? 0)} Tc`, `/${register(current)} ${fmt(runSize)} Tf`, `${fmt(style.xScale ?? 1)} 0 ${fmt(shear * yScale)} ${fmt(ySign * yScale)} ${fmt(start)} ${fmt(runY)} Tm <${encoded}> Tj`);
        start += advance;
        encoded = '';
        advance = 0;
    }
    const characters = [...line];
    for (let index = 0; index < characters.length; index++) {
        const character = characters[index];
        const unicode = character.codePointAt(0);
        const primaryGlyph = style.encode?.(primary, unicode) ?? primary.encodeCharacter(unicode);
        const font = primaryGlyph ? primary : fallback(unicode);
        const glyph = font === primary ? primaryGlyph : font.encodeCharacter(unicode);
        if (!glyph)
            throw new Error(`字体不支持字符「${character}」，请尝试其他字体。`);
        const fixedX = style.fixedPositions?.[index];
        if (fixedX !== undefined) {
            flush();
            current = font;
            start = fixedX;
        }
        else if (font !== current) {
            flush();
            current = font;
        }
        const hexDigits = (style.codeBytesOf?.(font) ?? 2) * 2;
        encoded += glyph.toString(16).padStart(hexDigits, '0');
        const calScale = (font === primary ? undefined : style.calibrationOf?.(font))?.sizeScale ?? 1;
        const rawAdv = style.glyphAdvanceEm?.(font, glyph, unicode) ?? font.advanceGlyph(glyph);
        const safeAdv = Number.isFinite(rawAdv) && rawAdv > 0 ? rawAdv : unicode > 0x2e80 ? 1 : 0.5;
        advance += (safeAdv * size * calScale + (style.letterSpacing ?? 0)) * (style.xScale ?? 1);
    }
    flush();
}
// Device-space glyph origins of stroked text, with the raw stroke state in effect.
function strokedGlyphs(page) {
    const glyphs = [];
    const device = new mupdf.Device({
        strokeText(text, stroke, ctm) {
            const style = {
                width: stroke.getLineWidth(),
                cap: stroke.getLineCap(),
                join: stroke.getLineJoin(),
                miter: stroke.getMiterLimit(),
                dashes: stroke.getDashes() ?? [],
                phase: stroke.getDashPhase()
            };
            text.walk({
                showGlyph(_font, trm) {
                    const matrix = mupdf.Matrix.concat(trm, ctm);
                    glyphs.push({ origin: [matrix[4], matrix[5]], style });
                }
            });
        }
    });
    try {
        page.run(device, mupdf.Matrix.identity);
        device.close();
    }
    finally {
        device.destroy();
    }
    return glyphs;
}
function findStroke(glyphs, origin) {
    let best;
    let distance = 0.05;
    for (const glyph of glyphs) {
        const next = Math.max(Math.abs(glyph.origin[0] - origin[0]), Math.abs(glyph.origin[1] - origin[1]));
        if (next < distance) {
            distance = next;
            best = glyph;
        }
    }
    return best?.style;
}
function sameStroke(a, b) {
    return (Math.abs(a.width - b.width) < 1e-3 &&
        a.cap === b.cap &&
        a.join === b.join &&
        Math.abs(a.miter - b.miter) < 1e-3 &&
        a.dashes.length === b.dashes.length &&
        a.dashes.every((value, index) => Math.abs(value - b.dashes[index]) < 1e-3));
}
/**
 * MuPDF's redaction rewrites the page content stream and drops stroke-state
 * operators (w, J, j, M, d) that precede stroked text. PDFs often fake bold
 * text with `2 Tr` plus a thin line width; losing that width makes every
 * untouched fake-bold line on the page render with the default width 1.
 * Re-insert the original stroke state before each stroked text-show operator.
 */
function restoreTextStroke(document, page, before) {
    if (!before.length)
        return;
    const broken = strokedGlyphs(page).some(glyph => {
        const original = findStroke(before, glyph.origin);
        return original && !sameStroke(original, glyph.style);
    });
    if (!broken)
        return;
    const pageObject = page.getObject();
    const existing = pageObject.get('Contents');
    const streams = [];
    if (existing.isArray())
        existing.forEach(value => streams.push(value));
    else if (!existing.isNull())
        streams.push(existing);
    // Latin-1 keeps a lossless one-character-per-byte view of the binary stream.
    let source = '';
    for (const stream of streams) {
        const bytes = stream.readStream().asUint8Array();
        for (let index = 0; index < bytes.length; index += 8192)
            source += String.fromCharCode(...bytes.subarray(index, index + 8192));
        source += '\n';
    }
    const number = (value) => String(Number(value.toFixed(6)));
    const identity = [1, 0, 0, 1, 0, 0];
    const insertions = [];
    const stack = [];
    // Device origins from page.run include the page transform (PDF space to top-left space).
    let ctm = page.getTransform();
    let mode = 0;
    let leading = 0;
    let rise = 0;
    let lineMatrix = identity;
    let positioned = false;
    let operands = [];
    let operandStart = -1;
    const white = (code) => code === 0 || code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
    const delimiter = (character) => '()<>[]{}/%'.includes(character);
    const nums = (count) => {
        const values = operands.slice(-count);
        return values.length === count && values.every(value => typeof value === 'number')
            ? values
            : undefined;
    };
    function moveLine(x, y) {
        lineMatrix = mupdf.Matrix.concat([1, 0, 0, 1, x, y], lineMatrix);
        positioned = true;
    }
    function show(at) {
        if (positioned && [1, 2, 5, 6].includes(mode)) {
            const text = mupdf.Matrix.concat(lineMatrix, ctm);
            const origin = [text[2] * rise + text[4], text[3] * rise + text[5]];
            const style = findStroke(before, origin);
            if (style)
                insertions.push({
                    at,
                    text: `${number(style.width)} w ${style.cap} J ${style.join} j ${number(style.miter)} M ` +
                        `[${style.dashes.map(number).join(' ')}] ${number(style.phase)} d\n`
                });
        }
        // Glyph advances move the text matrix; later shows inherit the state set here.
        positioned = false;
    }
    function operator(name, start) {
        const at = operandStart >= 0 ? operandStart : start;
        let values;
        switch (name) {
            case 'q':
                stack.push({ ctm, mode, leading, rise });
                break;
            case 'Q': {
                const saved = stack.pop();
                if (saved)
                    ({ ctm, mode, leading, rise } = saved);
                break;
            }
            case 'cm':
                if ((values = nums(6)))
                    ctm = mupdf.Matrix.concat(values, ctm);
                break;
            case 'BT':
                lineMatrix = identity;
                positioned = true;
                break;
            case 'Tm':
                if ((values = nums(6))) {
                    lineMatrix = values;
                    positioned = true;
                }
                break;
            case 'Td':
                if ((values = nums(2)))
                    moveLine(values[0], values[1]);
                break;
            case 'TD':
                if ((values = nums(2))) {
                    leading = -values[1];
                    moveLine(values[0], values[1]);
                }
                break;
            case 'T*':
                moveLine(0, -leading);
                break;
            case 'TL':
                if ((values = nums(1)))
                    leading = values[0];
                break;
            case 'Ts':
                if ((values = nums(1)))
                    rise = values[0];
                break;
            case 'Tr':
                if ((values = nums(1)))
                    mode = values[0];
                break;
            case 'Tj':
            case 'TJ':
                show(at);
                break;
            case "'":
            case '"':
                moveLine(0, -leading);
                show(at);
                break;
        }
        operands = [];
        operandStart = -1;
    }
    let index = 0;
    while (index < source.length) {
        const code = source.charCodeAt(index);
        const character = source[index];
        if (white(code)) {
            index++;
            continue;
        }
        if (character === '%') {
            while (index < source.length && source[index] !== '\n' && source[index] !== '\r')
                index++;
            continue;
        }
        const start = index;
        if (operandStart < 0)
            operandStart = start;
        if (character === '(') {
            let depth = 0;
            for (; index < source.length; index++) {
                const next = source[index];
                if (next === '\\')
                    index++;
                else if (next === '(')
                    depth++;
                else if (next === ')' && --depth === 0)
                    break;
            }
            index++;
            operands.push(null);
        }
        else if (character === '<' && source[index + 1] !== '<') {
            const end = source.indexOf('>', index);
            index = end < 0 ? source.length : end + 1;
            operands.push(null);
        }
        else if ('<>'.includes(character) && source[index + 1] === character) {
            index += 2;
            operands.push(null);
        }
        else if ('[]{}'.includes(character)) {
            index++;
            operands.push(null);
        }
        else if (character === '/') {
            index++;
            while (index < source.length &&
                !white(source.charCodeAt(index)) &&
                !delimiter(source[index]))
                index++;
            operands.push(null);
        }
        else {
            while (index < source.length &&
                !white(source.charCodeAt(index)) &&
                !delimiter(source[index]))
                index++;
            if (index === start) {
                // Stray delimiter such as ')' or '>': skip it.
                index++;
                continue;
            }
            const token = source.slice(start, index);
            if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(token))
                operands.push(Number(token));
            else if (token === 'true' || token === 'false' || token === 'null')
                operands.push(null);
            else if (token === 'BI') {
                // Inline image: skip binary data up to the EI operator.
                const data = source.indexOf('ID', index);
                let end = data < 0 ? source.length : data + 3;
                while (end < source.length) {
                    end = source.indexOf('EI', end);
                    if (end < 0) {
                        end = source.length;
                        break;
                    }
                    if (white(source.charCodeAt(end - 1)) &&
                        (end + 2 >= source.length || white(source.charCodeAt(end + 2))))
                        break;
                    end += 2;
                }
                index = Math.min(source.length, end + 2);
                operands = [];
                operandStart = -1;
            }
            else
                operator(token, start);
        }
    }
    if (!insertions.length)
        return;
    let output = '';
    let last = 0;
    for (const insertion of insertions) {
        output += source.slice(last, insertion.at) + insertion.text;
        last = insertion.at;
    }
    output += source.slice(last);
    const bytes = new Uint8Array(output.length);
    for (let offset = 0; offset < output.length; offset++)
        bytes[offset] = output.charCodeAt(offset);
    pageObject.put('Contents', document.addStream(bytes, {}));
}
function decodeCMapUtf16Hex(rawHex) {
    const hex = rawHex.replace(/\s+/g, '');
    if (!hex || hex.length % 2 !== 0)
        return null;
    if (hex.length === 2)
        return parseInt(hex, 16);
    if (hex.length % 4 !== 0)
        return null;
    const units = [];
    for (let i = 0; i < hex.length; i += 4) {
        units.push(parseInt(hex.slice(i, i + 4), 16));
    }
    const text = String.fromCharCode(...units);
    const codePoints = [...text];
    return codePoints.length === 1 ? codePoints[0].codePointAt(0) : null;
}
function parseToUnicodeCMap(cmapText) {
    const map = new Map();
    const charBlocks = cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
    for (const block of charBlocks) {
        const tokens = [...block[1].matchAll(/<([0-9a-fA-F\s]+)>/g)].map(m => m[1]);
        for (let i = 0; i + 1 < tokens.length; i += 2) {
            const gid = parseInt(tokens[i].replace(/\s+/g, ''), 16);
            const unicode = decodeCMapUtf16Hex(tokens[i + 1]);
            if (gid > 0 && unicode !== null && unicode > 0 && !map.has(unicode)) {
                map.set(unicode, gid);
            }
        }
    }
    const rangeBlocks = cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
    for (const block of rangeBlocks) {
        const tokens = [...block[1].matchAll(/<([0-9a-fA-F\s]+)>|\[([\s\S]*?)\]/g)];
        for (let i = 0; i + 2 < tokens.length; i += 3) {
            const startHex = tokens[i][1];
            const endHex = tokens[i + 1][1];
            if (!startHex || !endHex)
                continue;
            const startGid = parseInt(startHex.replace(/\s+/g, ''), 16);
            const endGid = parseInt(endHex.replace(/\s+/g, ''), 16);
            if (!(endGid >= startGid) || endGid - startGid > 65535)
                continue;
            const targetHex = tokens[i + 2][1];
            const targetArray = tokens[i + 2][2];
            if (targetHex !== undefined) {
                const baseUnicode = decodeCMapUtf16Hex(targetHex);
                if (baseUnicode === null)
                    continue;
                for (let gid = startGid; gid <= endGid; gid++) {
                    const unicode = baseUnicode + (gid - startGid);
                    if (gid > 0 && unicode > 0 && unicode <= 0x10ffff && !map.has(unicode)) {
                        map.set(unicode, gid);
                    }
                }
            }
            else if (targetArray !== undefined) {
                const items = [...targetArray.matchAll(/<([0-9a-fA-F\s]+)>/g)].map(m => m[1]);
                for (let offset = 0; offset <= endGid - startGid && offset < items.length; offset++) {
                    const gid = startGid + offset;
                    const unicode = decodeCMapUtf16Hex(items[offset]);
                    if (gid > 0 && unicode !== null && unicode > 0 && !map.has(unicode)) {
                        map.set(unicode, gid);
                    }
                }
            }
        }
    }
    return map;
}
function fontNames(page) {
    const entries = [];
    const visited = new Set();
    function decodeBytes(bytes) {
        if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
            try {
                const name = new TextDecoder('utf-16be').decode(bytes.subarray(2)).trim();
                if (readableFontName(name))
                    return name;
            }
            catch {
                /* ignore */
            }
        }
        for (const encoding of ['utf-8', 'gb18030']) {
            try {
                const name = new TextDecoder(encoding, { fatal: true }).decode(bytes).trim();
                if (readableFontName(name))
                    return name;
            }
            catch {
                /* Try the next PDF font-name encoding. */
            }
        }
        return '';
    }
    function nameBytes(object) {
        if (!object.isName())
            return null;
        const literal = object.toString(true, true).slice(1);
        const bytes = [];
        for (let index = 0; index < literal.length; index++) {
            if (literal[index] === '#' &&
                /^[0-9a-f]{2}$/i.test(literal.slice(index + 1, index + 3))) {
                bytes.push(parseInt(literal.slice(index + 1, index + 3), 16));
                index += 2;
            }
            else
                bytes.push(literal.charCodeAt(index));
        }
        return new Uint8Array(bytes);
    }
    function decode(object) {
        if (object.isString()) {
            const str = object.asString();
            if (readableFontName(str))
                return str;
            const raw = object.asByteString();
            return decodeBytes(Uint8Array.from(raw));
        }
        const bytes = nameBytes(object);
        return bytes ? decodeBytes(bytes) : '';
    }
    function visit(resources, depth) {
        if (depth > 8 || resources.isNull())
            return;
        resources.get('Font').forEach(font => {
            const subtype = font.get('Subtype').isName() ? font.get('Subtype').asName() : '';
            const isType3 = subtype === 'Type3';
            const descriptor = font.get('DescendantFonts', 0, 'FontDescriptor').isNull()
                ? font.get('FontDescriptor')
                : font.get('DescendantFonts', 0, 'FontDescriptor');
            const objects = [
                font.get('BaseFont'),
                font.get('DescendantFonts', 0, 'BaseFont'),
                ...(descriptor.isNull()
                    ? []
                    : [descriptor.get('FontName'), descriptor.get('FontFamily')]),
                font.get('Name')
            ];
            const encodingName = font.get('Encoding').isName() ? font.get('Encoding').asName() : '';
            const cidToGidObj = font.get('DescendantFonts', 0, 'CIDToGIDMap');
            const isIdentityCid = subtype === 'Type0' &&
                encodingName === 'Identity-H' &&
                (cidToGidObj.isNull() ||
                    (cidToGidObj.isName() && cidToGidObj.asName() === 'Identity'));
            let gidToCid;
            if (subtype === 'Type0' && encodingName === 'Identity-H' && cidToGidObj.isStream()) {
                try {
                    const mapBytes = cidToGidObj.readStream().asUint8Array();
                    gidToCid = new Map();
                    for (let cid = 0; cid * 2 + 1 < mapBytes.length; cid++) {
                        const gid = (mapBytes[cid * 2] << 8) | mapBytes[cid * 2 + 1];
                        if (gid > 0 && !gidToCid.has(gid))
                            gidToCid.set(gid, cid);
                    }
                }
                catch {
                    /* ignore malformed CIDToGIDMap stream */
                }
            }
            const isReusableType0 = isIdentityCid || Boolean(gidToCid);
            const isSingleByteFont = isType3 || subtype === 'TrueType' || subtype === 'Type1' || subtype === 'MMType1';
            const codeBytes = subtype === 'Type0' ? 2 : 1;
            let toUnicodeMap;
            if (isIdentityCid || isSingleByteFont) {
                try {
                    const toUnicode = font.get('ToUnicode');
                    if (toUnicode.isStream()) {
                        const streamBytes = toUnicode.readStream().asUint8Array();
                        const cmapText = new TextDecoder('latin1').decode(streamBytes);
                        const parsed = parseToUnicodeCMap(cmapText);
                        if (parsed.size > 0)
                            toUnicodeMap = parsed;
                    }
                }
                catch {
                    /* Ignore malformed ToUnicode streams and fall back to observed glyphs. */
                }
            }
            const aliasSet = new Set();
            for (const object of objects) {
                if (!object.isName())
                    continue;
                aliasSet.add(object.asName());
                const raw = nameBytes(object);
                if (raw) {
                    // Match MuPDF's lossy UTF-8 string conversion for non-UTF8 (e.g. GBK) BaseFont names.
                    aliasSet.add(new TextDecoder('utf-8', { fatal: false }).decode(raw));
                    aliasSet.add(new TextDecoder('latin1').decode(raw));
                }
            }
            if (isType3 && aliasSet.size === 0) {
                aliasSet.add('Unnamed-T3');
                aliasSet.add('');
            }
            const decodedNames = objects.map(decode).filter(Boolean);
            if (decodedNames.every(isGenericPdfFontName) && !descriptor.isNull()) {
                for (const streamKey of ['FontFile2', 'FontFile3', 'FontFile']) {
                    const fontStream = descriptor.get(streamKey);
                    if (fontStream.isStream()) {
                        try {
                            const faces = parseFontFaces(fontStream.readStream().asUint8Array());
                            for (const face of faces) {
                                for (const n of face.names) {
                                    if (!isGenericPdfFontName(n))
                                        decodedNames.unshift(n);
                                }
                            }
                        }
                        catch {
                            /* Ignore unreadable embedded font streams. */
                        }
                        break;
                    }
                }
            }
            entries.push({
                reference: isReusableType0 || isSingleByteFont ? font : undefined,
                gidToCid,
                codeBytes,
                isType3,
                toUnicodeMap,
                weight: !descriptor.isNull() &&
                    (descriptor.get('FontWeight').isInteger() ||
                        descriptor.get('FontWeight').isReal())
                    ? descriptor.get('FontWeight').asNumber()
                    : null,
                aliases: [...aliasSet],
                names: decodedNames
            });
        });
        resources.get('XObject').forEach(object => {
            if (object.get('Subtype').asName() !== 'Form')
                return;
            const id = object.asIndirect();
            if (id && visited.has(id))
                return;
            if (id)
                visited.add(id);
            visit(object.get('Resources'), depth + 1);
        });
    }
    visit(page.getObject().getInheritable('Resources'), 0);
    return entries;
}
function extract(page) {
    const glyphMaps = new Map();
    const stroked = new Set();
    const strokeStyles = new Map();
    const filled = new Set();
    const glyphKey = (font, origin) => `${font}:${origin[0].toFixed(2)}:${origin[1].toFixed(2)}`;
    const geometry = new Map();
    function capture(text, ctm, rawStroke) {
        const ctmScale = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
        text.walk({
            showGlyph(font, trm, glyph, unicode) {
                if (glyph < 0)
                    return;
                if (glyph > 0 && unicode >= 0 && unicode <= 0x10ffff) {
                    let map = glyphMaps.get(font.pointer);
                    if (!map) {
                        map = new Map();
                        glyphMaps.set(font.pointer, map);
                    }
                    map.set(unicode, glyph);
                }
                const matrix = mupdf.Matrix.concat(trm, ctm);
                const key = glyphKey(font.getName(), [matrix[4], matrix[5]]);
                geometry.set(key, { matrix, advance: font.advanceGlyph(glyph) * matrix[0] });
                if (rawStroke !== undefined) {
                    stroked.add(key);
                    strokeStyles.set(key, {
                        width: rawStroke.width * ctmScale,
                        cap: rawStroke.cap,
                        join: rawStroke.join,
                        miter: rawStroke.miter,
                        dashes: rawStroke.dashes.map(d => d * ctmScale),
                        phase: rawStroke.phase * ctmScale
                    });
                }
                else
                    filled.add(key);
            }
        });
    }
    const device = new mupdf.Device({
        fillText(text, ctm) {
            capture(text, ctm);
        },
        strokeText(text, stroke, ctm) {
            capture(text, ctm, {
                width: stroke.getLineWidth(),
                cap: stroke.getLineCap(),
                join: stroke.getLineJoin(),
                miter: stroke.getMiterLimit(),
                dashes: stroke.getDashes() ?? [],
                phase: stroke.getDashPhase()
            });
        }
    });
    try {
        page.run(device, mupdf.Matrix.identity);
        device.close();
    }
    finally {
        device.destroy();
    }
    const structured = page.toStructuredText('');
    const regions = [];
    let current;
    let lastRight = -Infinity;
    let lastOriginX = -Infinity;
    let horizontal = true;
    structured.walk({
        beginLine(_bounds, writingMode, direction) {
            current = undefined;
            lastRight = -Infinity;
            lastOriginX = -Infinity;
            horizontal = writingMode === 0 && Math.abs(direction[1]) < 0.01 && direction[0] > 0.99;
        },
        onChar(character, origin, font, size, quad, color) {
            const key = glyphKey(font.getName(), origin);
            const strokeStyle = strokeStyles.get(key);
            const strokeWidth = strokeStyle?.width;
            const strokeOnly = strokeWidth !== undefined && !filled.has(key);
            const actual = geometry.get(key);
            const charLeft = Math.min(quad[0], quad[4]);
            const charRight = Math.max(quad[2], quad[6]);
            // Split multi-column table rows that share one PDF text line:
            // MuPDF synthesizes space characters for wide column jumps (where `!actual` is true).
            if (horizontal && character === ' ' && !actual) {
                const syntheticSpan = current ? charRight - lastRight : charRight - charLeft;
                if (syntheticSpan > size * 0.85) {
                    current = undefined;
                    lastRight = charRight;
                    lastOriginX = origin[0];
                    return;
                }
            }
            if (horizontal &&
                current &&
                current.origins.length > 0 &&
                (charLeft - lastRight > size * 0.85 || origin[0] < lastOriginX - size * 0.25)) {
                current = undefined;
            }
            const traits = fontTraits(font.getName());
            const height = quad[5] - quad[1];
            const shear = Math.abs(height) > 0.001 ? (quad[0] - quad[4]) / height : 0;
            const bold = font.isBold() || traits.bold || stroked.has(key);
            const italic = font.isItalic() || traits.italic || Math.abs(shear) > 0.05;
            const rgb = color.length === 1 ? [color[0], color[0], color[0]] : color.slice(0, 3);
            const hex = '#' +
                rgb
                    .map(value => Math.round(Math.max(0, Math.min(1, value)) * 255)
                    .toString(16)
                    .padStart(2, '0'))
                    .join('');
            if (!current ||
                current.font !== font.getName() ||
                Math.abs(current.size - size) > 0.1 ||
                current.color !== hex ||
                current.bold !== bold ||
                current.italic !== italic ||
                current.strokeWidth !== strokeWidth ||
                current.strokeOnly !== strokeOnly) {
                current = {
                    id: String(regions.length),
                    text: '',
                    bounds: [Infinity, Infinity, -Infinity, -Infinity],
                    origin: [...origin],
                    size,
                    font: font.getName(),
                    sourceFont: font,
                    quads: [],
                    origins: [],
                    xScale: 1,
                    yScale: 1,
                    sourceYSign: -1,
                    advances: [],
                    shear,
                    letterSpacing: 0,
                    glyphMap: new Map(glyphMaps.get(font.pointer)),
                    strokeWidth,
                    strokeStyle,
                    strokeOnly,
                    sourceCodeBytes: 2,
                    isType3: font.getName() === 'Unnamed-T3',
                    bold,
                    italic,
                    weight: bold && !font.isBold() && !traits.bold
                        ? null
                        : weightFromFontName(font.getName()),
                    nativeWeight: weightFromFontName(font.getName()) ?? (font.isBold() ? 700 : 400),
                    fallbackFontId: defaultFontId,
                    color: hex,
                    editable: horizontal
                };
                regions.push(current);
            }
            current.text += character;
            current.quads.push([...quad]);
            current.origins.push([...origin]);
            const fallbackAdv = Math.max(0, charRight - charLeft);
            current.advances.push(actual && Number.isFinite(actual.advance) && actual.advance > 0
                ? actual.advance
                : fallbackAdv);
            if (actual &&
                size > 0 &&
                Math.abs(actual.matrix[1]) < 0.01 &&
                actual.matrix[0] > 0 &&
                Math.abs(actual.matrix[3]) > 0) {
                current.xScale = actual.matrix[0] / size;
                current.yScale = Math.abs(actual.matrix[3]) / size;
                current.sourceYSign = actual.matrix[3] > 0 ? 1 : -1;
                current.shear = actual.matrix[2] / Math.abs(actual.matrix[3]);
            }
            for (let i = 0; i < 8; i += 2) {
                current.bounds[0] = Math.min(current.bounds[0], quad[i]);
                current.bounds[1] = Math.min(current.bounds[1], quad[i + 1]);
                current.bounds[2] = Math.max(current.bounds[2], quad[i]);
                current.bounds[3] = Math.max(current.bounds[3], quad[i + 1]);
            }
            lastRight = charRight;
            lastOriginX = origin[0];
        },
        endLine() {
            current = undefined;
            lastRight = -Infinity;
            lastOriginX = -Infinity;
        }
    });
    structured.destroy();
    const names = fontNames(page);
    for (const region of regions) {
        let metadata = names.filter(entry => entry.aliases.includes(region.font));
        // Horizontal and vertical Type0 wrappers often share the same face name.
        // Equivalent horizontal wrappers may also have different subset prefixes.
        if (region.editable && metadata.length > 1) {
            const horizontal = metadata.filter(entry => entry.reference?.get('Encoding').toString() === '/Identity-H');
            const first = horizontal[0];
            const descendant = first?.reference?.get('DescendantFonts', 0).asIndirect();
            if (first &&
                descendant &&
                horizontal.every(entry => entry.reference?.get('DescendantFonts', 0).asIndirect() === descendant)) {
                const matching = horizontal.find(entry => [...region.text].every(c => {
                    const u = c.codePointAt(0);
                    const gid = region.glyphMap.get(u);
                    return gid !== undefined && entry.toUnicodeMap?.get(u) === gid;
                }));
                if (matching)
                    metadata = [matching];
            }
        }
        if (metadata.length === 0 && region.isType3) {
            metadata = names.filter(entry => entry.isType3);
        }
        if (metadata.length === 1) {
            const matched = metadata[0];
            region.sourceReference = matched.reference;
            region.sourceCodeBytes = matched.codeBytes;
            region.isType3 = matched.isType3;
            if (matched.gidToCid) {
                for (const [unicode, gid] of region.glyphMap) {
                    const cid = matched.gidToCid.get(gid);
                    if (cid !== undefined)
                        region.glyphMap.set(unicode, cid);
                }
            }
            // Single-byte PDF strings contain character codes, not FreeType glyph indices.
            if (matched.codeBytes === 1 && !matched.isType3 && matched.reference) {
                const encoding = matched.reference.get('Encoding').toString();
                if (encoding === '/WinAnsiEncoding' ||
                    encoding === '/StandardEncoding' ||
                    (encoding === 'null' &&
                        matched.reference.get('Subtype').toString() === '/Type1')) {
                    for (let u = 32; u <= 126; u++) {
                        if (region.sourceFont.encodeCharacter(u))
                            region.glyphMap.set(u, u);
                    }
                }
            }
            const toUnicodeMap = matched.toUnicodeMap;
            if (toUnicodeMap) {
                for (const [unicode, gid] of toUnicodeMap) {
                    if (matched.codeBytes === 1 || !region.glyphMap.has(unicode)) {
                        region.glyphMap.set(unicode, gid);
                    }
                }
            }
        }
        const descriptorWeight = metadata.length === 1 &&
            metadata[0].weight != null &&
            metadata[0].weight >= 100 &&
            metadata[0].weight <= 900
            ? metadata[0].weight
            : null;
        if (isGenericPdfFontName(region.font)) {
            const candidate = metadata.length === 1 ? metadata[0] : names.length === 1 ? names[0] : undefined;
            const better = candidate?.names.find(n => !isGenericPdfFontName(n)) ?? candidate?.names[0];
            if (better)
                region.font = better;
        }
        const namedWeight = weightFromFontName(region.font);
        region.nativeWeight =
            descriptorWeight ?? namedWeight ?? (region.sourceFont.isBold() ? 700 : 400);
        const strokeSyntheticBold = region.strokeWidth !== undefined && !region.strokeOnly && region.nativeWeight < 600;
        if (strokeSyntheticBold) {
            region.weight = null;
            region.bold = true;
        }
        else if (descriptorWeight !== null) {
            if (!region.bold || descriptorWeight >= 600)
                region.weight = descriptorWeight;
            region.bold ||= descriptorWeight >= 600;
        }
        else if (namedWeight !== null && !region.bold) {
            region.weight = namedWeight;
        }
        const fallbackStyle = strokeSyntheticBold
            ? {
                weight: region.nativeWeight,
                bold: region.nativeWeight >= 600,
                italic: region.italic
            }
            : region;
        region.fallbackFontId = !isGenericPdfFontName(region.font)
            ? resolveFontId('auto', region.font, fallbackStyle)
            : resolveFontId(region.sourceFont.isMono()
                ? 'noto-mono'
                : region.sourceFont.isSerif()
                    ? 'noto-serif-sc'
                    : defaultFontId, undefined, fallbackStyle);
        const chars = [...region.text];
        const spacings = [];
        for (let index = 1; index < chars.length; index++) {
            const advance = region.advances[index - 1];
            const spacing = (region.origins[index][0] - region.origins[index - 1][0] - advance) /
                region.xScale;
            if (Math.abs(spacing) < region.size)
                spacings.push(spacing);
        }
        if (spacings.length)
            region.letterSpacing = spacings.sort((a, b) => a - b)[Math.floor(spacings.length / 2)];
    }
    return regions.filter(region => region.text.replace(/[\s\u200B-\u200D\uFEFF\u00AD]/g, '').length > 0);
}
export function inspectPage(data, pageIndex) {
    const document = new mupdf.PDFDocument(data);
    try {
        const page = document.loadPage(pageIndex);
        try {
            return extract(page).map(({ sourceFont: _font, quads: _quads, origins: _origins, sourceYSign: _sourceYSign, advances: _advances, glyphMap: _glyphMap, sourceReference: _sourceReference, sourceCodeBytes: _sourceCodeBytes, isType3: _isType3, ...region }) => region);
        }
        finally {
            page.destroy();
        }
    }
    finally {
        document.destroy();
    }
}
export function planChangeStyle(change, original) {
    const weight = change.weight === undefined ? (original?.weight ?? null) : change.weight;
    const bold = typeof weight === 'number'
        ? weight >= 600
        : (change.bold ?? original?.bold ?? fontTraits(change.fontId ?? '').bold);
    const italic = change.italic ?? original?.italic ?? fontTraits(change.fontId ?? '').italic;
    const autoFont = !change.fontId || change.fontId === 'auto';
    const sameBold = !!original && bold === original.bold && (weight === null || weight === original.weight);
    const keepStroke = autoFont && sameBold && original?.strokeWidth !== undefined;
    const strokeWidth = keepStroke ? original?.strokeWidth : undefined;
    const strokeStyle = keepStroke ? original?.strokeStyle : undefined;
    const strokeOnly = keepStroke ? Boolean(original?.strokeOnly) : false;
    const matchesNativeUnstroked = autoFont &&
        !!original &&
        !keepStroke &&
        !original.strokeOnly &&
        italic === original.italic &&
        (weight ?? (bold ? 700 : 400)) === original.nativeWeight;
    const useSourceFont = autoFont &&
        !!original &&
        ((sameBold && italic === original.italic) || matchesNativeUnstroked);
    // When preserving original strokeWidth, stroke thickening is applied on top of the base glyphs.
    // Select the fallback font at the original font's nativeWeight so fallback glyphs aren't double-bolded.
    const fallbackStyle = keepStroke && original
        ? {
            weight: original.nativeWeight,
            bold: original.nativeWeight >= 600,
            italic
        }
        : { bold, italic, weight };
    const selectedFontId = resolveFontId(autoFont ? original?.fallbackFontId : change.fontId, autoFont ? original?.font : undefined, fallbackStyle);
    const cjkFallbackId = resolveFontId(defaultFontId, undefined, fallbackStyle);
    const visualCandidateFontIds = autoFont && original && needsVisualMatch(original.font, original.text)
        ? VISUAL_CJK_FAMILIES.map(familyId => resolveFontId(familyId, undefined, fallbackStyle))
        : [];
    return {
        weight,
        bold,
        italic,
        useSourceFont,
        strokeWidth,
        strokeStyle,
        strokeOnly,
        selectedFontId,
        cjkFallbackId,
        visualCandidateFontIds
    };
}
const VISUAL_CJK_FAMILIES = [
    'wenkai',
    'zhenkai',
    'zhuque-fangsong',
    'noto-serif-sc',
    'noto-sans-sc',
    'ma-shan-zheng',
    'zcool-xiaowei'
];
function extractMaskFromPixmap(pixels, box, scale, baseY, em) {
    let minX = box;
    let minY = box;
    let maxX = -1;
    let maxY = -1;
    for (let py = 0; py < box; py++) {
        for (let px = 0; px < box; px++) {
            const darkness = (255 - pixels[py * box + px]) / 255;
            if (darkness > 0.15) {
                if (px < minX)
                    minX = px;
                if (px > maxX)
                    maxX = px;
                if (py < minY)
                    minY = py;
                if (py > maxY)
                    maxY = py;
            }
        }
    }
    if (maxX < minX || maxY < minY)
        return null;
    const grid = 24;
    const mask = new Float32Array(grid * grid);
    const w = Math.max(1, maxX - minX + 1);
    const h = Math.max(1, maxY - minY + 1);
    for (let gy = 0; gy < grid; gy++) {
        const sy = Math.min(box - 1, Math.floor(minY + ((gy + 0.5) / grid) * h));
        for (let gx = 0; gx < grid; gx++) {
            const sx = Math.min(box - 1, Math.floor(minX + ((gx + 0.5) / grid) * w));
            mask[gy * grid + gx] = (255 - pixels[sy * box + sx]) / 255;
        }
    }
    return {
        heightEm: h / (scale * em),
        centerFromBaseEm: ((minY + maxY) / 2 - baseY) / (scale * em),
        mask
    };
}
// Render sample glyphs directly through the PDF page pipeline while stripping all
// paths, images, and shades (yellow anti-counterfeit patterns, borders, stamps).
// This allows visual style matching even for Type 3 vector fonts that cannot be
// rasterized standalone outside the page context.
function renderPageGlyphProfiles(page, original, maxSamples = 3) {
    const chars = [...original.text];
    const cjkIndices = [];
    const otherIndices = [];
    const seen = new Set();
    for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const code = ch.codePointAt(0);
        if (seen.has(code) || /\s/.test(ch) || !original.quads[i] || !original.origins[i])
            continue;
        seen.add(code);
        if (code >= 0x4e00 && code <= 0x9fff)
            cjkIndices.push(i);
        else if (code > 0x20)
            otherIndices.push(i);
    }
    const chosen = (cjkIndices.length ? cjkIndices : otherIndices).slice(0, maxSamples);
    const em = original.size * (original.yScale || 1);
    if (!chosen.length || em <= 0.5)
        return [];
    const box = 64;
    const results = [];
    for (const index of chosen) {
        const unicode = chars[index].codePointAt(0);
        const quad = original.quads[index];
        const origin = original.origins[index];
        const qMinX = Math.min(quad[0], quad[2], quad[4], quad[6]);
        const qMaxX = Math.max(quad[0], quad[2], quad[4], quad[6]);
        const qMinY = Math.min(quad[1], quad[3], quad[5], quad[7]);
        const qMaxY = Math.max(quad[1], quad[3], quad[5], quad[7]);
        const qw = Math.max(1, qMaxX - qMinX);
        const qh = Math.max(1, qMaxY - qMinY);
        const scale = 46 / Math.max(qw, qh);
        const cx = (qMinX + qMaxX) / 2;
        const cy = (qMinY + qMaxY) / 2;
        const tx = box / 2 - cx * scale;
        const ty = box / 2 - cy * scale;
        const baseY = origin[1] * scale + ty;
        const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, box, box], false);
        let draw;
        let filter;
        try {
            pix.clear(255);
            draw = new mupdf.DrawDevice([scale, 0, 0, scale, tx, ty], pix);
            const drawDevice = draw;
            filter = new mupdf.Device({
                fillText(text, ctm) {
                    drawDevice.fillText(text, ctm, mupdf.ColorSpace.DeviceGray, [0], 1);
                },
                strokeText(text, stroke, ctm) {
                    drawDevice.strokeText(text, stroke, ctm, mupdf.ColorSpace.DeviceGray, [0], 1);
                }
            });
            page.run(filter, mupdf.Matrix.identity);
            filter.close();
            draw.close();
            const profile = extractMaskFromPixmap(pix.getPixels(), box, scale, baseY, em);
            if (profile)
                results.push({ u: unicode, profile });
        }
        catch {
            /* ignore failed crop */
        }
        finally {
            filter?.destroy();
            draw?.destroy();
            pix.destroy();
        }
    }
    return results;
}
function renderGlyphVisual(font, unicode, gidOverride, ySign = -1) {
    const gid = gidOverride ?? font.encodeCharacter(unicode);
    if (!gid)
        return null;
    const box = 64;
    const em = 40;
    const baseX = 12;
    const baseY = 48;
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, box, box], false);
    const text = new mupdf.Text();
    let dev;
    try {
        pix.clear(255);
        dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
        text.showGlyph(font, [em, 0, 0, ySign * em, baseX, baseY], gid, unicode);
        dev.fillText(text, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, [0], 1);
        dev.close();
        const pixels = pix.getPixels();
        let minX = box;
        let minY = box;
        let maxX = -1;
        let maxY = -1;
        for (let py = 0; py < box; py++) {
            for (let px = 0; px < box; px++) {
                const darkness = (255 - pixels[py * box + px]) / 255;
                if (darkness > 0.15) {
                    if (px < minX)
                        minX = px;
                    if (px > maxX)
                        maxX = px;
                    if (py < minY)
                        minY = py;
                    if (py > maxY)
                        maxY = py;
                }
            }
        }
        if (maxX < minX || maxY < minY)
            return null;
        const grid = 24;
        const mask = new Float32Array(grid * grid);
        const w = Math.max(1, maxX - minX + 1);
        const h = Math.max(1, maxY - minY + 1);
        for (let gy = 0; gy < grid; gy++) {
            const sy = Math.min(box - 1, Math.floor(minY + ((gy + 0.5) / grid) * h));
            for (let gx = 0; gx < grid; gx++) {
                const sx = Math.min(box - 1, Math.floor(minX + ((gx + 0.5) / grid) * w));
                mask[gy * grid + gx] = (255 - pixels[sy * box + sx]) / 255;
            }
        }
        return {
            heightEm: h / em,
            centerFromBaseEm: ((minY + maxY) / 2 - baseY) / em,
            mask
        };
    }
    catch {
        return null;
    }
    finally {
        dev?.destroy();
        text.destroy();
        pix.destroy();
    }
}
function maskCosineSimilarity(a, b) {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        const va = a[i];
        const vb = b[i];
        dot += va * vb;
        na += va * va;
        nb += vb * vb;
    }
    return dot / (Math.sqrt(na * nb) || 1);
}
function sampleRegionCharacters(original, maxSamples = 3) {
    const cjk = [];
    const other = [];
    const seen = new Set();
    for (const ch of original.text) {
        const code = ch.codePointAt(0);
        if (seen.has(code) || /\s/.test(ch))
            continue;
        seen.add(code);
        const gid = original.glyphMap.get(code) ?? original.sourceFont.encodeCharacter(code);
        if (!gid)
            continue;
        if (code >= 0x4e00 && code <= 0x9fff)
            cjk.push(code);
        else if (code > 0x20)
            other.push(code);
    }
    return (cjk.length ? cjk : other).slice(0, maxSamples);
}
function calibrateVisualMetrics(original, targetFont) {
    const samples = sampleRegionCharacters(original, 3);
    let scaleSum = 0;
    let origCenterSum = 0;
    let targetCenterSum = 0;
    let count = 0;
    for (const unicode of samples) {
        const origGid = original.glyphMap.get(unicode) ?? original.sourceFont.encodeCharacter(unicode);
        const origVis = renderGlyphVisual(original.sourceFont, unicode, origGid, original.sourceYSign);
        const targetVis = renderGlyphVisual(targetFont, unicode);
        if (!origVis || !targetVis || targetVis.heightEm <= 0.05 || origVis.heightEm <= 0.05) {
            continue;
        }
        scaleSum += origVis.heightEm / targetVis.heightEm;
        origCenterSum += origVis.centerFromBaseEm;
        targetCenterSum += targetVis.centerFromBaseEm;
        count++;
    }
    if (count === 0) {
        // Fallback for Type 3 fonts whose charprocs aren't rasterizable standalone:
        // estimate visual height directly from observed PDF quad heights.
        const cjkHeights = [];
        const chars = [...original.text];
        for (let i = 0; i < chars.length && cjkHeights.length < 3; i++) {
            const code = chars[i].codePointAt(0);
            if (code < 0x4e00 || code > 0x9fff)
                continue;
            const q = original.quads[i];
            if (!q)
                continue;
            const qh = Math.abs(q[5] - q[1]) / (original.size * (original.yScale || 1));
            if (qh > 0.3 && qh < 1.3)
                cjkHeights.push(qh);
        }
        if (!cjkHeights.length)
            return { sizeScale: 1, yOffsetFactor: 0 };
        const avgQuadEm = cjkHeights.reduce((a, b) => a + b, 0) / cjkHeights.length;
        const sampleVis = renderGlyphVisual(targetFont, 0x89c4); // '规'
        if (!sampleVis || sampleVis.heightEm <= 0.05)
            return { sizeScale: 1, yOffsetFactor: 0 };
        const rawScale = Math.max(0.76, Math.min(1.12, (avgQuadEm * 0.88) / sampleVis.heightEm));
        return {
            sizeScale: Math.abs(rawScale - 1) < 0.03 ? 1 : rawScale,
            yOffsetFactor: 0
        };
    }
    const rawScale = Math.max(0.76, Math.min(1.15, scaleSum / count));
    const sizeScale = Math.abs(rawScale - 1) < 0.025 ? 1 : rawScale;
    const avgOrigCenter = origCenterSum / count;
    const avgTargetCenter = targetCenterSum / count;
    const rawYOffset = Math.max(-0.15, Math.min(0.15, avgOrigCenter - avgTargetCenter * sizeScale));
    const yOffsetFactor = Math.abs(rawYOffset) < 0.01 ? 0 : rawYOffset;
    return { sizeScale, yOffsetFactor };
}
function selectBestVisualFont(page, original, candidateLocalFonts, builtinIds, library, requiredChars) {
    const samples = sampleRegionCharacters(original, 3);
    let origProfiles = original.isType3
        ? []
        : samples
            .map(u => {
            const gid = original.glyphMap.get(u) ?? original.sourceFont.encodeCharacter(u);
            return {
                u,
                profile: renderGlyphVisual(original.sourceFont, u, gid, original.sourceYSign)
            };
        })
            .filter((item) => !!item.profile);
    if (!origProfiles.length) {
        origProfiles = renderPageGlyphProfiles(page, original, 3);
    }
    if (!origProfiles.length)
        return null;
    function scoreFont(candidate) {
        let sum = 0;
        let matched = 0;
        for (const { u, profile } of origProfiles) {
            const candProfile = renderGlyphVisual(candidate, u);
            if (!candProfile)
                continue;
            sum += maskCosineSimilarity(profile.mask, candProfile.mask);
            matched++;
        }
        return matched > 0 ? sum / matched : -1;
    }
    const scoredBuiltins = [];
    for (const id of builtinIds) {
        try {
            const f = library.get(id);
            const score = scoreFont(f);
            if (score >= 0) {
                scoredBuiltins.push({
                    id,
                    label: fontDefinition(id).label,
                    score
                });
            }
        }
        catch {
            /* ignore unloaded candidate */
        }
    }
    scoredBuiltins.sort((a, b) => b.score - a.score);
    const bestBuiltin = scoredBuiltins[0];
    const suggestions = scoredBuiltins.slice(0, 3);
    let bestLocal;
    for (const payload of candidateLocalFonts ?? []) {
        let instance;
        try {
            instance = new mupdf.Font(payload.label, payload.bytes, payload.subfont ?? 0);
            const covers = [...requiredChars].every(ch => ch === '\n' || instance.encodeCharacter(ch.codePointAt(0)) !== 0);
            if (!covers) {
                instance.destroy();
                continue;
            }
            const score = scoreFont(instance);
            if (!bestLocal || score > bestLocal.score) {
                bestLocal?.font.destroy();
                bestLocal = { font: instance, payload, score };
                instance = undefined;
            }
            else {
                instance.destroy();
            }
        }
        catch {
            instance?.destroy();
        }
    }
    const bestBuiltinScore = bestBuiltin?.score ?? -1;
    if (bestLocal && bestLocal.score >= Math.max(0.55, bestBuiltinScore - 0.02)) {
        return { kind: 'local', font: bestLocal.font, payload: bestLocal.payload, suggestions };
    }
    bestLocal?.font.destroy();
    return bestBuiltin ? { kind: 'builtin', fontId: bestBuiltin.id, suggestions } : null;
}
function calibrateHorizontalScale(original, targetFont) {
    const baseXScale = original.xScale || 1;
    const chars = [...original.text];
    let origSum = 0;
    let targetSum = 0;
    let count = 0;
    for (let i = 0; i < chars.length; i++) {
        const origAdv = original.advances[i];
        if (origAdv === undefined || !Number.isFinite(origAdv) || origAdv <= 0)
            continue;
        const unicode = chars[i].codePointAt(0);
        const gid = targetFont.encodeCharacter(unicode);
        if (!gid)
            continue;
        const targetAdv = targetFont.advanceGlyph(gid) * original.size * baseXScale;
        if (!Number.isFinite(targetAdv) || targetAdv <= 0)
            continue;
        origSum += origAdv;
        targetSum += targetAdv;
        count++;
    }
    if (count < 2 || targetSum <= 0)
        return baseXScale;
    const ratio = origSum / targetSum;
    if (Math.abs(ratio - 1) < 0.015)
        return baseXScale;
    return baseXScale * Math.max(0.9, Math.min(1.1, ratio));
}
function computeFixedPositions(original, line, change) {
    if (Math.abs(change.size - original.size) >= 0.05 ||
        Math.abs(change.x - original.origin[0]) >= 0.5 ||
        Math.abs(change.y - original.origin[1]) >= 0.5) {
        return undefined;
    }
    const origChars = [...original.text];
    const newChars = [...line];
    let common = 0;
    while (common < origChars.length &&
        common < newChars.length &&
        origChars[common] === newChars[common]) {
        common++;
    }
    const positions = new Array(newChars.length);
    // Keep columns aligned when an insertion fits inside the original padding.
    const suffix = origChars.slice(common).join('');
    const padding = suffix.match(/^ {2,}(?=\S)/)?.[0];
    if (padding && line.endsWith(suffix) && newChars.length > origChars.length) {
        const next = common + padding.length;
        const offset = newChars.length - origChars.length;
        const start = original.origins[common]?.[0];
        const end = original.origins[next]?.[0];
        const needed = offset * original.size * original.xScale;
        if (start !== undefined && end !== undefined && needed < end - start) {
            for (let i = next; i < origChars.length; i++) {
                positions[i + offset] = original.origins[i]?.[0];
            }
        }
    }
    for (let i = 0; i < common; i++) {
        positions[i] = original.origins[i]?.[0];
    }
    if (common < newChars.length) {
        if (common < origChars.length) {
            positions[common] = original.origins[common]?.[0];
        }
        else {
            const lastOrigin = original.origins[common - 1]?.[0];
            const lastAdvance = original.advances[common - 1];
            if (lastOrigin !== undefined &&
                lastAdvance !== undefined &&
                Number.isFinite(lastAdvance)) {
                positions[common] =
                    lastOrigin + lastAdvance + original.letterSpacing * original.xScale;
            }
        }
    }
    return positions;
}
// A subset can be shared by several pages, each with its own partial ToUnicode.
// Only borrow codes for the exact same embedded TrueType stream and identity map.
function sharedGlyphs(document, region, text) {
    const extra = new Map();
    const missing = new Set([...text].map(c => c.codePointAt(0)).filter(u => u !== 10 && !region.glyphMap.has(u)));
    const source = region.sourceReference;
    if (!missing.size || !source)
        return extra;
    function streamId(font) {
        if (font.get('Encoding').toString() !== '/Identity-H')
            return 0;
        const cid = font.get('DescendantFonts', 0);
        if (cid.get('CIDToGIDMap').toString() !== '/Identity')
            return 0;
        return cid.get('FontDescriptor', 'FontFile2').asIndirect();
    }
    const id = streamId(source);
    if (!id)
        return extra;
    const visited = new Set();
    for (let i = 0; i < document.countPages() && missing.size; i++) {
        try {
            document
                .findPage(i)
                .getInheritable('Resources')
                .get('Font')
                .forEach(font => {
                if (!missing.size || streamId(font) !== id)
                    return;
                const cmap = font.get('ToUnicode');
                if (!cmap.isStream() || visited.has(cmap.asIndirect()))
                    return;
                visited.add(cmap.asIndirect());
                const map = parseToUnicodeCMap(new TextDecoder().decode(cmap.readStream().asUint8Array()));
                for (const u of missing) {
                    const gid = map.get(u);
                    if (gid && gid <= 0xffff) {
                        extra.set(u, gid);
                        missing.delete(u);
                    }
                }
            });
        }
        catch {
            // An unreadable sibling page must not prevent editing the current one.
        }
    }
    return extra;
}
export class RequiredFonts extends Error {
    ids;
    constructor(ids) {
        super('需要加载替代字体');
        this.ids = ids;
    }
}
export function changeText(data, pageIndex, change, fontAssets) {
    if (!Number.isFinite(change.size) || change.size < 6 || change.size > 144)
        throw new Error('字号必须在 6 到 144 之间。');
    if (!Number.isFinite(change.x) || !Number.isFinite(change.y))
        throw new Error('请输入有效的文字位置。');
    if (!/^#[0-9a-f]{6}$/i.test(change.color))
        throw new Error('请选择有效的文字颜色。');
    // Work on a new document so a failed replacement never changes the active file.
    const document = new mupdf.PDFDocument(data);
    const page = document.loadPage(pageIndex);
    const library = fontLibrary(fontAssets);
    let customMupdfFont;
    try {
        const regions = extract(page);
        const original = change.regionId === undefined
            ? undefined
            : regions.find(region => region.id === change.regionId);
        if (change.regionId !== undefined && !original)
            throw new Error('原文字已变化，请重新选择。');
        if (original && !original.editable)
            throw new Error('暂不支持修改旋转或竖排文字。');
        const plan = planChangeStyle(change, original);
        const { weight, bold, italic, strokeWidth, strokeStyle, strokeOnly, selectedFontId: initialSelectedFontId, cjkFallbackId, visualCandidateFontIds } = plan;
        let selectedFontId = initialSelectedFontId;
        const canEmbedSource = !!original && (!original.isType3 || Boolean(original.sourceReference));
        let font = plan.useSourceFont && canEmbedSource ? original?.sourceFont : undefined;
        const extra = font && original ? sharedGlyphs(document, original, change.text) : undefined;
        let usedFallback = false;
        let usedLocalFont = false;
        let customPayload = change.customFont;
        let activeFontLabel = fontDefinition(selectedFontId).label;
        let suggestions = [];
        function encode(value, unicode) {
            if (value === original?.sourceFont) {
                const mapped = original.glyphMap.get(unicode) ?? extra?.get(unicode);
                if (mapped !== undefined)
                    return mapped;
                // If sourceFont is a stripped subset without a usable cmap, only trust glyphMap.
                return original.sourceReference && original.glyphMap.size > 0
                    ? 0
                    : value.encodeCharacter(unicode);
            }
            return value.encodeCharacter(unicode);
        }
        const missingInSource = !font ||
            [...change.text].some(character => character !== '\n' && encode(font, character.codePointAt(0)) === 0);
        if (missingInSource && (!customPayload || !font)) {
            const required = new Set([selectedFontId, cjkFallbackId, ...visualCandidateFontIds]);
            const missing = [...required].filter(id => !fontAssets[id]);
            if (missing.length)
                throw new RequiredFonts(missing);
        }
        if (!font) {
            font = library.get(selectedFontId);
            usedFallback = !!original && (!change.fontId || change.fontId === 'auto');
        }
        else {
            if (missingInSource) {
                if (customPayload) {
                    try {
                        const candidate = new mupdf.Font(customPayload.label, customPayload.bytes, customPayload.subfont ?? 0);
                        const coversMissing = [...change.text].every(character => character === '\n' ||
                            encode(font, character.codePointAt(0)) !== 0 ||
                            candidate.encodeCharacter(character.codePointAt(0)) !== 0);
                        if (coversMissing) {
                            customMupdfFont = candidate;
                            usedLocalFont = true;
                            activeFontLabel = customPayload.label;
                        }
                        else {
                            candidate.destroy();
                        }
                    }
                    catch {
                        /* Fall through to visual/built-in fallback. */
                    }
                }
                else if (original && visualCandidateFontIds.length > 0) {
                    const visualMatch = selectBestVisualFont(page, original, change.candidateLocalFonts, visualCandidateFontIds, library, change.text);
                    if (visualMatch) {
                        suggestions = visualMatch.suggestions;
                        if (visualMatch.kind === 'local') {
                            customMupdfFont = visualMatch.font;
                            customPayload = visualMatch.payload;
                            usedLocalFont = true;
                            activeFontLabel = visualMatch.payload.label;
                        }
                        else if (visualMatch.kind === 'builtin') {
                            selectedFontId = visualMatch.fontId;
                            activeFontLabel = fontDefinition(selectedFontId).label;
                        }
                    }
                }
                if (!usedLocalFont) {
                    if (!fontAssets[selectedFontId] || !fontAssets[cjkFallbackId])
                        throw new RequiredFonts([selectedFontId, cjkFallbackId]);
                    usedFallback = true;
                    activeFontLabel = fontDefinition(selectedFontId).label;
                }
            }
        }
        const before = original ? snapshotPage(page) : undefined;
        let patched = false;
        function removeOriginal() {
            if (original) {
                const strokes = strokedGlyphs(page);
                const annotation = page.createAnnotation('Redact');
                // A narrow band inside each character removes its text operator without
                // touching nearby lines. No fill, image removal, or line-art removal.
                annotation.setQuadPoints(original.quads.map(quad => {
                    const top = quad[1] + (quad[5] - quad[1]) * 0.35;
                    const bottom = quad[1] + (quad[5] - quad[1]) * 0.65;
                    return [
                        quad[0] + 0.01,
                        top,
                        quad[2] - 0.01,
                        top,
                        quad[4] + 0.01,
                        bottom,
                        quad[6] - 0.01,
                        bottom
                    ];
                }));
                annotation.applyRedaction(0, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
                restoreTextStroke(document, page, strokes);
            }
        }
        if (!change.text && original) {
            patched = patchText(document, page, original, '', () => undefined);
            if (!patched)
                removeOriginal();
        }
        if (change.text) {
            const pageObject = page.getObject();
            const resources = document.newDictionary();
            pageObject
                .getInheritable('Resources')
                .forEach((value, key) => resources.put(key, value));
            const fonts = document.newDictionary();
            resources.get('Font').forEach((value, key) => fonts.put(key, value));
            const registered = new Map();
            function register(value) {
                let key = registered.get(value);
                if (!key) {
                    key = 'PaperText' + Date.now() + '_' + registered.size;
                    registered.set(value, key);
                    const reference = value === original?.sourceFont && original.sourceReference
                        ? original.sourceReference
                        : document.addFont(value);
                    const isSingleByteOriginal = value === original?.sourceFont &&
                        original.sourceReference &&
                        original.sourceCodeBytes === 1;
                    const reuseOriginalMapping = isSingleByteOriginal ||
                        (value === original?.sourceFont &&
                            original.sourceReference &&
                            [...change.text].every(character => character === '\n' ||
                                original.glyphMap.has(character.codePointAt(0)) ||
                                encode(value, character.codePointAt(0)) === 0));
                    if (reuseOriginalMapping) {
                        fonts.put(key, reference);
                        return key;
                    }
                    if (value === original?.sourceFont && original.glyphMap.size) {
                        // This copy belongs only to the replacement text. Preserve the old font's
                        // resources while providing Unicode mappings for the reused glyph IDs.
                        const copy = document.newDictionary();
                        reference.forEach((entry, name) => copy.put(name, entry));
                        const mappings = new Map();
                        for (const character of change.text) {
                            if (character === '\n')
                                continue;
                            const unicode = character.codePointAt(0);
                            const glyph = encode(value, unicode);
                            if (glyph)
                                mappings.set(glyph, unicode);
                        }
                        const cmap = [
                            '/CIDInit /ProcSet findresource begin',
                            '12 dict begin',
                            'begincmap',
                            '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
                            '/CMapName /PaperUnicode def',
                            '/CMapType 2 def',
                            '1 begincodespacerange',
                            '<0000> <FFFF>',
                            'endcodespacerange'
                        ];
                        const pairs = [...mappings].map(([glyph, unicode]) => {
                            const text = String.fromCodePoint(unicode);
                            let utf16 = '';
                            for (let index = 0; index < text.length; index++)
                                utf16 += text.charCodeAt(index).toString(16).padStart(4, '0');
                            return `<${glyph.toString(16).padStart(4, '0')}> <${utf16}>`;
                        });
                        for (let index = 0; index < pairs.length; index += 100) {
                            const batch = pairs.slice(index, index + 100);
                            cmap.push(`${batch.length} beginbfchar`, ...batch, 'endbfchar');
                        }
                        cmap.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
                        copy.put('ToUnicode', document.addStream(cmap.join('\n'), {}));
                        fonts.put(key, document.addObject(copy));
                    }
                    else
                        fonts.put(key, reference);
                }
                return key;
            }
            resources.put('Font', fonts);
            const inverse = mupdf.Matrix.invert(page.getTransform());
            const color = [1, 3, 5].map(offset => parseInt(change.color.slice(offset, offset + 2), 16) / 255);
            const commands = ['q', inverse.join(' ') + ' cm', color.join(' ') + ' rg', 'BT'];
            commands.push(color.join(' ') + ' RG');
            const effectiveXScale = original && font !== original.sourceFont
                ? calibrateHorizontalScale(original, font)
                : original?.xScale;
            const observedEmAdvances = new Map();
            if (original) {
                const origChars = [...original.text];
                const denom = original.size * (original.xScale || 1);
                if (denom > 0) {
                    for (let i = 0; i < origChars.length; i++) {
                        const adv = original.advances[i];
                        if (adv !== undefined && Number.isFinite(adv) && adv > 0) {
                            observedEmAdvances.set(origChars[i].codePointAt(0), adv / denom);
                        }
                    }
                }
            }
            const calibrationCache = new Map();
            function getCalibration(target) {
                if (!original || target === original.sourceFont)
                    return undefined;
                let cal = calibrationCache.get(target);
                if (!cal) {
                    cal = calibrateVisualMetrics(original, target);
                    calibrationCache.set(target, cal);
                }
                return cal;
            }
            function fallback(unicode) {
                if (customMupdfFont?.encodeCharacter(unicode))
                    return customMupdfFont;
                const candidate = library.get(selectedFontId);
                return candidate.encodeCharacter(unicode) ? candidate : library.get(cjkFallbackId);
            }
            if (original &&
                font === original.sourceFont &&
                change.size === original.size &&
                change.color.toLowerCase() === original.color.toLowerCase() &&
                change.x === original.origin[0] &&
                change.y === original.origin[1]) {
                patched = patchText(document, page, original, change.text, unicode => {
                    const code = encode(original.sourceFont, unicode);
                    if (code) {
                        return {
                            code,
                            bytes: original.sourceCodeBytes,
                            font: extra?.has(unicode) ? register(original.sourceFont) : undefined,
                            width: original.sourceFont.advanceGlyph(original.sourceFont.encodeCharacter(unicode) || code)
                        };
                    }
                    const face = fallback(unicode);
                    const gid = face.encodeCharacter(unicode);
                    if (!gid)
                        return;
                    const metrics = getCalibration(face);
                    return {
                        code: gid,
                        bytes: 2,
                        font: register(face),
                        width: face.advanceGlyph(gid),
                        scale: metrics?.sizeScale,
                        rise: metrics?.yOffsetFactor
                    };
                });
            }
            if (!patched) {
                removeOriginal();
                change.text.split('\n').forEach((line, index) => {
                    const fixedPositions = index === 0 && original && font === original.sourceFont
                        ? computeFixedPositions(original, line, change)
                        : undefined;
                    writeTextLine(commands, line, change.x, change.y + index * change.size * 1.4, change.size, font, fallback, register, {
                        bold,
                        weight,
                        nativeWeight: font === original?.sourceFont ? original?.nativeWeight : undefined,
                        fontWeightOf: value => value === customMupdfFont
                            ? customPayload?.weight
                            : library.weightOf(value),
                        codeBytesOf: value => value === original?.sourceFont ? original.sourceCodeBytes : 2,
                        primaryYSign: font === original?.sourceFont ? original?.sourceYSign : -1,
                        calibrationOf: getCalibration,
                        glyphAdvanceEm: (value, glyph, unicode) => {
                            if (value === original?.sourceFont) {
                                const raw = value.advanceGlyph(glyph);
                                if (Number.isFinite(raw) && raw > 0)
                                    return raw;
                                const obs = observedEmAdvances.get(unicode);
                                if (obs !== undefined)
                                    return obs;
                            }
                            return value.advanceGlyph(glyph);
                        },
                        encode,
                        italic,
                        xScale: effectiveXScale,
                        yScale: original?.yScale,
                        shear: font === original?.sourceFont ? original?.shear : undefined,
                        letterSpacing: original?.letterSpacing,
                        strokeWidth,
                        strokeStyle,
                        strokeOnly,
                        allowSyntheticBold: !original,
                        fixedPositions
                    });
                });
                commands.push('ET', 'Q');
                const contents = document.newArray();
                const existing = pageObject.get('Contents');
                // Isolate any graphics state left by the original page contents.
                contents.push(document.addStream('q\n', {}));
                if (existing.isArray())
                    existing.forEach(value => contents.push(value));
                else if (!existing.isNull())
                    contents.push(existing);
                contents.push(document.addStream('Q\n' + commands.join('\n'), {}));
                pageObject.put('Contents', contents);
            }
            if (registered.size)
                pageObject.put('Resources', resources);
        }
        const buffer = document.saveToBuffer('garbage=4,compress=yes');
        try {
            const data = buffer.asUint8Array().slice();
            if (before && original)
                verifyPage(before, data, pageIndex, original, change);
            return {
                data,
                patched,
                usedFallback,
                usedLocalFont,
                renderedStyle: {
                    originalFont: font === original?.sourceFont && !usedFallback && !usedLocalFont,
                    localFont: usedLocalFont,
                    partialFallback: usedFallback && font === original?.sourceFont,
                    strokeWidth,
                    fontLabel: activeFontLabel,
                    suggestions
                },
                fontLabel: activeFontLabel
            };
        }
        finally {
            buffer.destroy();
        }
    }
    finally {
        customMupdfFont?.destroy();
        library.destroy();
        page.destroy();
        document.destroy();
    }
}
export function writePlacements(data, fields, fontAssets) {
    const document = new mupdf.PDFDocument(data);
    const library = fontLibrary(fontAssets);
    const registered = new Map();
    try {
        for (let index = 0; index < document.countPages(); index++) {
            const items = fields.filter(field => field.page === index + 1);
            if (!items.length)
                continue;
            const page = document.loadPage(index);
            try {
                const bounds = page.getBounds();
                const object = page.getObject();
                const resources = document.newDictionary();
                object
                    .getInheritable('Resources')
                    .forEach((value, key) => resources.put(key, value));
                const fonts = document.newDictionary();
                resources.get('Font').forEach((value, key) => fonts.put(key, value));
                const images = document.newDictionary();
                resources.get('XObject').forEach((value, key) => images.put(key, value));
                const prefix = 'PaperComponent' + Date.now();
                function register(value) {
                    let entry = registered.get(value);
                    if (!entry) {
                        entry = {
                            key: 'PaperFont' + registered.size,
                            reference: document.addFont(value)
                        };
                        registered.set(value, entry);
                    }
                    fonts.put(entry.key, entry.reference);
                    return entry.key;
                }
                const commands = ['q', mupdf.Matrix.invert(page.getTransform()).join(' ') + ' cm'];
                for (const field of items) {
                    if (![field.x, field.y, field.width, field.height].every(Number.isFinite) ||
                        field.width <= 0 ||
                        field.height <= 0 ||
                        field.x < 0 ||
                        field.y < 0 ||
                        field.x + field.width > bounds[2] - bounds[0] + 0.1 ||
                        field.y + field.height > bounds[3] - bounds[1] + 0.1)
                        throw new Error('组件超出页面，请调整位置和大小。');
                    if (field.kind === 'text') {
                        if (!field.text.trim())
                            continue;
                        const font = library.get(resolveFontId(field.fontId, undefined, field));
                        if (!Number.isFinite(field.size) ||
                            field.size < 0.1 ||
                            field.size > 144 ||
                            !/^#[0-9a-f]{6}$/i.test(field.color))
                            throw new Error('请检查文本框字号和颜色。');
                        const lines = field.lines ?? field.text.split('\n');
                        const baseline = field.baseline ?? field.size * 1.136;
                        if (!Number.isFinite(baseline) ||
                            lines.length * field.size * 1.4 > field.height + 0.5)
                            throw new Error('文本框高度不足，请增大文本框或缩小字号。');
                        const color = [1, 3, 5].map(offset => parseInt(field.color.slice(offset, offset + 2), 16) / 255);
                        commands.push('q', `${field.x} ${field.y} ${field.width} ${field.height} re W n`, color.join(' ') + ' rg', color.join(' ') + ' RG', 'BT');
                        lines.forEach((line, lineIndex) => {
                            const appearance = fontAppearance(field.fontId, field);
                            const cjkFallback = resolveFontId(defaultFontId, undefined, appearance);
                            writeTextLine(commands, line, field.x, field.y + baseline + lineIndex * field.size * 1.4, field.size, font, () => library.get(cjkFallback), register, {
                                ...field,
                                fontWeightOf: value => library.weightOf(value),
                                bold: appearance.bold,
                                weight: appearance.weight,
                                italic: appearance.italic
                            });
                        });
                        commands.push('ET', 'Q');
                    }
                    else if (field.image) {
                        if (!field.image.startsWith('data:image/png;base64,'))
                            throw new Error('签章或签名图片格式无效。');
                        const imageBytes = Uint8Array.from(atob(field.image.split(',')[1]), character => character.charCodeAt(0));
                        const image = new mupdf.Image(imageBytes);
                        try {
                            const scale = Math.min(field.width / image.getWidth(), field.height / image.getHeight());
                            const width = image.getWidth() * scale;
                            const height = image.getHeight() * scale;
                            const key = prefix + '_' + field.id.replace(/[^a-z0-9]/gi, '');
                            images.put(key, document.addImage(image));
                            commands.push('q', `${width} 0 0 ${-height} ${field.x + (field.width - width) / 2} ${field.y + (field.height + height) / 2} cm`, `/${key} Do`, 'Q');
                        }
                        finally {
                            image.destroy();
                        }
                    }
                }
                commands.push('Q');
                resources.put('Font', fonts);
                resources.put('XObject', images);
                object.put('Resources', resources);
                const contents = document.newArray();
                contents.push(document.addStream('q\n', {}));
                const existing = object.get('Contents');
                if (existing.isArray())
                    existing.forEach(value => contents.push(value));
                else if (!existing.isNull())
                    contents.push(existing);
                contents.push(document.addStream('Q\n' + commands.join('\n'), {}));
                object.put('Contents', contents);
            }
            finally {
                page.destroy();
            }
        }
        const result = document.saveToBuffer('garbage=4,compress=yes');
        try {
            return result.asUint8Array().slice();
        }
        finally {
            result.destroy();
        }
    }
    finally {
        library.destroy();
        document.destroy();
    }
}
