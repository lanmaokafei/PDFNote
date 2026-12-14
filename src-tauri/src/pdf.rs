//! 极简 PDF 写入器：把手写本页面（JPEG）按 A4 逐页嵌入。
//!
//! 不引入 printpdf 之类的大依赖：只需要「每页一张图 + 可选不可见文字层」这一种结构，
//! 手写 PDF 语法（Catalog / Pages / Page / XObject / xref）比适配一个库更可控，
//! 也避免为新依赖增加编译时间与体积。
//!
//! 文字层用于「导出后能搜索」：渲染模式 3（不可见），Type0 + Identity-H，
//! 每个 UTF-16 码元直接当 CID；不嵌入中文字体（字不画出来，缺字也不影响观感）。
//! 另写一份 ToUnicode，把码元映射回 Unicode，PDFKit/Preview 实测可直接提取。

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfTextWord {
    pub text: String,
    /// 归一化 x / 宽度（0–1），y 与高度沿用整行。
    pub x: f64,
    pub width: f64,
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfTextLine {
    /// 该行文字；空白行会被跳过。
    pub text: String,
    /// 归一化坐标（0–1，左上原点），与 OCR 行盒一致。
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// 可选词盒：按词逐段定位，选择更贴合笔迹；为空时退回整行。
    #[serde(default)]
    pub words: Vec<PdfTextWord>,
}

pub struct PdfImagePage {
    pub width: u32,
    pub height: u32,
    /// JPEG 原始字节（DCTDecode 可直接嵌入，不需要重新编码）。
    pub jpeg: Vec<u8>,
    /// 不可见文字层；空表示这页只有图。
    pub lines: Vec<PdfTextLine>,
}

const A4_WIDTH: f64 = 595.28;
const A4_HEIGHT: f64 = 841.89;

fn clamp01(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// 一行正文：换行与制表转空格，丢掉控制字符与非 BMP 字符（ToUnicode 只按 BMP 码元映射）。
fn normalize_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last_space = false;
    for ch in text.chars() {
        let ch = if ch == '\n' || ch == '\r' || ch == '\t' { ' ' } else { ch };
        if ch.is_control() {
            continue;
        }
        if (ch as u32) > 0xFFFF {
            continue;
        }
        if ch == ' ' {
            if last_space || out.is_empty() {
                continue;
            }
            last_space = true;
            out.push(ch);
            continue;
        }
        last_space = false;
        out.push(ch);
    }
    out.trim_end().to_string()
}

fn utf16_codes(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn hex_of(codes: &[u16]) -> String {
    let mut out = String::with_capacity(codes.len() * 4);
    for code in codes {
        out.push_str(&format!("{code:04X}"));
    }
    out
}

/// 粗略字宽（em）：只用于给 Tz 一个合理值，不影响可搜索性。
fn estimated_width(text: &str, size: f64) -> f64 {
    let mut em = 0.0;
    for ch in text.chars() {
        let width = if ch == ' ' {
            0.33
        } else if ch.is_ascii_uppercase() || ch.is_ascii_digit() {
            0.60
        } else if ch.is_ascii_lowercase() {
            0.52
        } else if (ch as u32) >= 0x2E80 {
            1.0
        } else {
            0.7
        };
        em += width;
    }
    em * size
}

fn text_content(lines: &[PdfTextLine]) -> String {
    let mut content = String::new();
    for line in lines {
        let text = normalize_line(&line.text);
        if text.is_empty() {
            continue;
        }
        let width = clamp01(line.width) * A4_WIDTH;
        let height = clamp01(line.height) * A4_HEIGHT;
        if width < 2.0 || height < 2.0 {
            continue;
        }
        let x = clamp01(line.x) * A4_WIDTH;
        let top = clamp01(line.y) * A4_HEIGHT;
        let size = (height * 0.82).clamp(3.0, 40.0);
        // 基线在行盒底部上方一点；换算到 PDF 的左下原点。
        let baseline = (A4_HEIGHT - top - height + height * 0.12).clamp(1.0, A4_HEIGHT - 1.0);
        let words: Vec<(&String, f64, f64)> = line.words.iter().filter_map(|word| {
            let text = normalize_line(&word.text);
            let word_width = clamp01(word.width) * A4_WIDTH;
            if text.is_empty() || word_width < 1.0 {
                None
            } else {
                Some((&word.text, clamp01(word.x) * A4_WIDTH, word_width))
            }
        }).collect();
        if words.is_empty() {
            let natural = estimated_width(&text, size).max(1.0);
            let scale = (width / natural * 100.0).clamp(10.0, 100.0);
            let codes = utf16_codes(&text);
            content.push_str(&format!(
                "BT /F1 {size:.2} Tf 3 Tr {scale:.2} Tz 1 0 0 1 {x:.2} {baseline:.2} Tm <{}> Tj ET\n",
                hex_of(&codes)
            ));
        } else {
            // 每个词单独 Tm/Tj，但仍在一个 BT/ET 内，提取顺序保持连续。
            content.push_str(&format!("BT /F1 {size:.2} Tf 3 Tr\n"));
            for (raw, _, word_width) in &words {
                let word = normalize_line(raw);
                let word_width = *word_width;
                if word.is_empty() {
                    continue;
                }
                let natural = estimated_width(&word, size).max(1.0);
                let scale = (word_width / natural * 100.0).clamp(10.0, 100.0);
                let codes = utf16_codes(&word);
                let scale = scale as f64;
                content.push_str(&format!(
                    "{scale:.2} Tz 1 0 0 1 {raw_x:.2} {baseline:.2} Tm <{}> Tj\n",
                    hex_of(&codes),
                    raw_x = raw,
                ));
            }
            content.push_str("ET\n");
        }
        let _ = x;
    }
    content
}

fn to_unicode_cmap(pages: &[PdfImagePage]) -> String {
    use std::collections::BTreeSet;
    let mut codes: BTreeSet<u16> = BTreeSet::new();
    for page in pages {
        for line in &page.lines {
            let text = normalize_line(&line.text);
            if text.is_empty() {
                continue;
            }
            codes.extend(utf16_codes(&text));
        }
    }
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n\
         12 dict begin\n\
         begincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n\
         /CMapType 2 def\n\
         1 begincodespacerange\n\
         <0000> <FFFF>\n\
         endcodespacerange\n",
    );
    let list: Vec<u16> = codes.into_iter().collect();
    for chunk in list.chunks(100) {
        cmap.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for code in chunk {
            cmap.push_str(&format!("<{code:04X}> <{code:04X}>\n"));
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    cmap
}

/// 拼出完整 PDF 字节。页序就是传入顺序。
pub fn build_pdf(pages: &[PdfImagePage]) -> Result<Vec<u8>, String> {
    if pages.is_empty() {
        return Err("没有可导出的页面".into());
    }
    for page in pages {
        if page.width == 0 || page.height == 0 {
            return Err("页面尺寸不合法".into());
        }
        if page.jpeg.len() < 4 || page.jpeg[0..2] != [0xFF, 0xD8] {
            return Err("页面图片不是 JPEG".into());
        }
    }

    let page_count = pages.len();
    // 1 = Catalog，2 = Pages；每页 3 个对象（Page / Contents / Image）；
    // 末尾固定 3 个字体对象（Type0 / CIDFont / ToUnicode），没有文字层也留着，保持 xref 稳定。
    let font_number = 2 + page_count * 3 + 1;
    let cid_number = font_number + 1;
    let tounicode_number = font_number + 2;
    let object_count = tounicode_number;
    let mut out: Vec<u8> = Vec::with_capacity(page_count * 120_000);
    let mut offsets: Vec<usize> = vec![0; object_count + 1];

    out.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let begin_object = |out: &mut Vec<u8>, offsets: &mut Vec<usize>, number: usize, body: &str| {
        offsets[number] = out.len();
        out.extend_from_slice(format!("{number} 0 obj\n{body}\nendobj\n").as_bytes());
    };

    begin_object(&mut out, &mut offsets, 1, "<< /Type /Catalog /Pages 2 0 R >>");

    let kids: Vec<String> = (0..page_count).map(|index| format!("{} 0 R", 3 + index * 3)).collect();
    begin_object(
        &mut out,
        &mut offsets,
        2,
        &format!("<< /Type /Pages /Kids [{}] /Count {page_count} >>", kids.join(" ")),
    );

    for (index, page) in pages.iter().enumerate() {
        let page_number = 3 + index * 3;
        let content_number = page_number + 1;
        let image_number = page_number + 2;

        begin_object(
            &mut out,
            &mut offsets,
            page_number,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {A4_WIDTH} {A4_HEIGHT}] \
                 /Resources << /XObject << /Im0 {image_number} 0 R >> \
                 /Font << /F1 {font_number} 0 R >> >> \
                 /Contents {content_number} 0 R >>"
            ),
        );

        let text = text_content(&page.lines);
        let content = format!("q {A4_WIDTH} 0 0 {A4_HEIGHT} 0 0 cm /Im0 Do Q\n{text}");
        begin_object(
            &mut out,
            &mut offsets,
            content_number,
            &format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        );

        // 图片流是二进制：单独写 header / 数据 / endstream，Length 用原始字节数。
        offsets[image_number] = out.len();
        out.extend_from_slice(
            format!(
                "{image_number} 0 obj\n<< /Type /XObject /Subtype /Image /Width {} /Height {} \
                 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                page.width,
                page.height,
                page.jpeg.len()
            )
            .as_bytes(),
        );
        out.extend_from_slice(&page.jpeg);
        out.extend_from_slice(b"\nendstream\nendobj\n");
    }

    begin_object(
        &mut out,
        &mut offsets,
        font_number,
        &format!(
            "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /Identity-H \
             /DescendantFonts [{cid_number} 0 R] /ToUnicode {tounicode_number} 0 R >>"
        ),
    );
    begin_object(
        &mut out,
        &mut offsets,
        cid_number,
        "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light \
         /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> \
         /FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 6 \
         /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 \
         /CapHeight 880 /StemV 93 >> /DW 1000 >>",
    );

    let cmap = to_unicode_cmap(pages);
    begin_object(
        &mut out,
        &mut offsets,
        tounicode_number,
        &format!(
            "<< /Type /CMap /CMapName /Adobe-Identity-UCS /CIDSystemInfo \
             << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> /Length {} >>\nstream\n{cmap}\nendstream",
            cmap.len()
        ),
    );

    let xref_offset = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n", object_count + 1).as_bytes());
    out.extend_from_slice(b"0000000000 65535 f \n");
    for number in 1..=object_count {
        out.extend_from_slice(format!("{:010} 00000 n \n", offsets[number]).as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            object_count + 1
        )
        .as_bytes(),
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{build_pdf, PdfImagePage, PdfTextLine, PdfTextWord};

    /// 1×1 白色 JPEG，够通过 JPEG 头校验与结构测试。
    const TINY_JPEG: &[u8] = &[
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00,
        0x48, 0x00, 0x48, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06,
        0x05, 0x08, 0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0A, 0x0C, 0x14, 0x0D, 0x0C, 0x0B, 0x0B,
        0x0C, 0x19, 0x12, 0x13, 0x0F, 0x14, 0x1D, 0x1A, 0x1F, 0x1E, 0x1D, 0x1A, 0x1C, 0x1C, 0x20,
        0x24, 0x2E, 0x27, 0x20, 0x22, 0x2C, 0x23, 0x1C, 0x1C, 0x28, 0x37, 0x29, 0x2C, 0x30, 0x31,
        0x34, 0x34, 0x34, 0x1F, 0x27, 0x39, 0x3D, 0x38, 0x32, 0x3C, 0x2E, 0x33, 0x34, 0x32, 0xFF,
        0xC0, 0x00, 0x0B, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xC4, 0x00,
        0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x09, 0xFF, 0xC4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xDA, 0x00, 0x08,
        0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, 0x2A, 0x9F, 0xFF, 0xD9,
    ];

    fn page() -> PdfImagePage {
        PdfImagePage { width: 1, height: 1, jpeg: TINY_JPEG.to_vec(), lines: Vec::new() }
    }

    fn line(text: &str) -> PdfTextLine {
        PdfTextLine {
            text: text.into(),
            x: 0.1,
            y: 0.2,
            width: 0.6,
            height: 0.04,
            words: Vec::new(),
        }
    }

    fn xref_total(bytes: &[u8]) -> usize {
        let marker = b"xref\n0 ";
        let xref_start = bytes.windows(marker.len()).position(|window| window == marker).unwrap() + marker.len();
        let header_end = xref_start + bytes[xref_start..].iter().position(|byte| *byte == b'\n').unwrap();
        std::str::from_utf8(&bytes[xref_start..header_end]).unwrap().trim().parse().unwrap()
    }

    #[test]
    fn builds_pages_and_valid_xref() {
        let bytes = build_pdf(&[page(), page()]).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.starts_with("%PDF-1.4"));
        assert!(text.contains("/Count 2"));
        assert_eq!(text.matches("/Type /Page ").count(), 2);
        assert_eq!(text.matches("/Subtype /Image").count(), 2);
        assert!(text.trim_end().ends_with("%%EOF"));

        // xref 里的偏移按字节算，测试也必须用字节切片（PDF 里含二进制 JPEG）。
        let total = xref_total(&bytes);
        assert_eq!(total, 2 + 2 * 3 + 3 + 1);
        // 每条 20 字节："0000000000 65535 f \n"，第一行是 free entry。
        let marker = b"xref\n0 ";
        let xref_start = bytes.windows(marker.len()).position(|window| window == marker).unwrap() + marker.len();
        let header_end = xref_start + bytes[xref_start..].iter().position(|byte| *byte == b'\n').unwrap();
        let entries_start = header_end + 1 + 20;
        for number in 1..total {
            let entry = &bytes[entries_start + (number - 1) * 20..entries_start + (number - 1) * 20 + 10];
            let offset: usize = std::str::from_utf8(entry).unwrap().parse().unwrap();
            let prefix = format!("{number} 0 obj");
            assert!(bytes[offset..].starts_with(prefix.as_bytes()), "对象 {number} 偏移不对");
        }
    }

    #[test]
    fn writes_invisible_text_layer_with_unicode_cmap() {
        let page = PdfImagePage {
            width: 1,
            height: 1,
            jpeg: TINY_JPEG.to_vec(),
            lines: vec![line("能量工厂"), line("Mitochondria")],
        };
        let bytes = build_pdf(&[page]).unwrap();
        // 需要人工用预览/PDFKit 验证可搜索性时：PDF_DEBUG_OUT=/tmp/x.pdf cargo test ...
        if let Ok(path) = std::env::var("PDF_DEBUG_OUT") {
            std::fs::write(path, &bytes).unwrap();
        }
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("/Subtype /Type0"), "要有 Type0 字体");
        assert!(text.contains("/Encoding /Identity-H"));
        assert!(text.contains("/ToUnicode"), "要写 ToUnicode，保证能提取");
        // 渲染模式 3 = 不可见文字，不改变导出观感。
        assert_eq!(text.matches("3 Tr").count(), 2);
        // 「能量工厂」的 UTF-16 码元。
        assert!(text.contains("<80FD91CF5DE55382>"), "中文要按 UTF-16 写");
        // ToUnicode 覆盖同一批码元。
        assert!(text.contains("<80FD> <80FD>"));
        assert!(text.contains("/Font << /F1"));
    }

    #[test]
    fn writes_word_level_text_boxes() {
        let mut line = line("能量工厂");
        line.words = vec![
            PdfTextWord { text: "能".into(), x: 0.10, width: 0.04 },
            PdfTextWord { text: "量".into(), x: 0.14, width: 0.04 },
            PdfTextWord { text: "工".into(), x: 0.18, width: 0.04 },
            PdfTextWord { text: "厂".into(), x: 0.22, width: 0.04 },
        ];
        let page = PdfImagePage { width: 1, height: 1, jpeg: TINY_JPEG.to_vec(), lines: vec![line] };
        let bytes = build_pdf(&[page]).unwrap();
        if let Ok(path) = std::env::var("PDF_DEBUG_OUT") {
            std::fs::write(path, &bytes).unwrap();
        }
        let text = String::from_utf8_lossy(&bytes);
        assert_eq!(text.matches("3 Tr").count(), 1, "整行只开一次文字模式");
        assert_eq!(text.matches(" Tm ").count(), 4, "每个词单独定位");
        assert!(text.contains("<80FD>"));
        assert!(text.contains("<91CF>"));
    }

    #[test]
    fn skips_blank_lines_and_clamps_geometry() {
        let page = PdfImagePage {
            width: 1,
            height: 1,
            jpeg: TINY_JPEG.to_vec(),
            lines: vec![
                PdfTextLine { text: "   \n\t ".into(), x: 0.0, y: 0.0, width: 0.1, height: 0.1, words: Vec::new() },
                PdfTextLine { text: "有效文字".into(), x: 9.0, y: -3.0, width: 0.5, height: 0.05, words: Vec::new() },
            ],
        };
        let bytes = build_pdf(&[page]).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert_eq!(text.matches("BT /F1").count(), 1, "空白行不写");
        assert!(text.contains("1 0 0 1 595.28 "), "越界坐标要夹到页内");
    }

    #[test]
    fn rejects_empty_and_non_jpeg() {
        assert!(build_pdf(&[]).is_err());
        let mut broken = page();
        broken.jpeg = vec![0x89, b'P', b'N', b'G'];
        assert!(build_pdf(&[broken]).is_err());
    }
}
