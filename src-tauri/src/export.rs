use crate::db::Database;
use crc32fast::hash as crc32;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use serde_json::Value;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

const EXPORT_BATCH_SIZE: usize = 500;

const CSV_HEADERS: &[&str] = &[
    "client_id",
    "connection_name",
    "topic",
    "payload",
    "qos",
    "retain",
    "direction",
    "createAt",
    "payload_format_indicator",
    "message_expiry_interval",
    "topic_alias",
    "response_topic",
    "correlation_data",
    "subscription_identifier",
    "content_type",
    "user_properties",
];

const EXCEL_HEADERS: &[&str] = &[
    "client_id",
    "topic",
    "payload",
    "qos",
    "retain",
    "direction",
    "createAt",
    "payload_format_indicator",
    "message_expiry_interval",
    "topic_alias",
    "response_topic",
    "correlation_data",
    "subscription_identifier",
    "content_type",
    "user_properties",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Json,
    Yaml,
    Xml,
    Csv,
    Excel,
}

impl ExportFormat {
    pub fn parse(format: &str) -> Result<Self, String> {
        match format.trim().to_ascii_lowercase().as_str() {
            "json" => Ok(Self::Json),
            "yaml" | "yml" => Ok(Self::Yaml),
            "xml" => Ok(Self::Xml),
            "csv" => Ok(Self::Csv),
            "excel" | "xlsx" => Ok(Self::Excel),
            other => Err(format!("Unsupported export format: {}", other)),
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Yaml => "yaml",
            Self::Xml => "xml",
            Self::Csv => "csv",
            Self::Excel => "xlsx",
        }
    }
}

pub fn export_format_extension(format: &str) -> Result<&'static str, String> {
    Ok(ExportFormat::parse(format)?.extension())
}

pub fn csv_header_line() -> String {
    CSV_HEADERS.join(",")
}

pub fn csv_escape_field(val: &str) -> String {
    if val.contains([',', '"', '\n', '\r']) {
        let mut out = String::with_capacity(val.len() + 2);
        out.push('"');
        for ch in val.chars() {
            if ch == '"' {
                out.push('"');
            }
            out.push(ch);
        }
        out.push('"');
        out
    } else {
        val.to_string()
    }
}

fn value_to_plain_string(val: Option<&Value>) -> String {
    match val {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(other) => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn message_field_values(conn: &Value, msg: &Value, include_conn_name: bool) -> Vec<Value> {
    let props = msg.get("properties").and_then(Value::as_object);
    let prop = |key: &str| -> Value {
        props
            .and_then(|p| p.get(key))
            .cloned()
            .unwrap_or(Value::Null)
    };
    let direction = if msg.get("out").and_then(Value::as_bool).unwrap_or(false) {
        Value::String("publish".to_string())
    } else {
        Value::String("received".to_string())
    };
    let user_props = props
        .and_then(|p| p.get("userProperties"))
        .filter(|v| !v.is_null())
        .map(|v| Value::String(serde_json::to_string(v).unwrap_or_default()))
        .unwrap_or_else(|| Value::String(String::new()));

    let mut out = Vec::with_capacity(if include_conn_name { 16 } else { 15 });
    out.push(conn.get("clientId").cloned().unwrap_or(Value::Null));
    if include_conn_name {
        out.push(conn.get("name").cloned().unwrap_or(Value::Null));
    }
    out.push(msg.get("topic").cloned().unwrap_or(Value::Null));
    out.push(msg.get("payload").cloned().unwrap_or(Value::Null));
    out.push(msg.get("qos").cloned().unwrap_or(Value::Null));
    out.push(msg.get("retain").cloned().unwrap_or(Value::Null));
    out.push(direction);
    out.push(msg.get("createAt").cloned().unwrap_or(Value::Null));
    out.push(prop("payloadFormatIndicator"));
    out.push(prop("messageExpiryInterval"));
    out.push(prop("topicAlias"));
    out.push(prop("responseTopic"));
    out.push(prop("correlationData"));
    out.push(prop("subscriptionIdentifier"));
    out.push(prop("contentType"));
    out.push(user_props);
    out
}

pub fn message_to_csv_row(conn: &Value, msg: &Value) -> String {
    message_field_values(conn, msg, true)
        .iter()
        .map(|v| csv_escape_field(&value_to_plain_string(Some(v))))
        .collect::<Vec<_>>()
        .join(",")
}

fn yaml_needs_quoting(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    if matches!(
        s.to_ascii_lowercase().as_str(),
        "true" | "false" | "null" | "~" | "yes" | "no" | "on" | "off" | "y" | "n"
    ) {
        return true;
    }
    if s.starts_with([' ', '\t', '-', '?', ':', ',', '[', ']', '{', '}', '#', '&', '*', '!', '|', '>', '\'', '"', '%', '@', '`'])
        || s.ends_with([' ', '\t'])
    {
        return true;
    }
    if s.parse::<f64>().is_ok() {
        return true;
    }
    [": ", " #", "\n", "\r", "\t", "[", "]", "{", "}", ","]
        .iter()
        .any(|pat| s.contains(pat))
        || s.chars().any(|c| c.is_control())
}

fn yaml_quote_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn yaml_format_key(key: &str) -> String {
    if yaml_needs_quoting(key) {
        yaml_quote_string(key)
    } else {
        key.to_string()
    }
}

pub fn yaml_emit_value(value: &Value, indent: usize) -> String {
    let pad = " ".repeat(indent);
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => {
            if yaml_needs_quoting(s) {
                yaml_quote_string(s)
            } else {
                s.clone()
            }
        }
        Value::Array(arr) => {
            if arr.is_empty() {
                return "[]".to_string();
            }
            let mut lines = Vec::with_capacity(arr.len());
            for item in arr {
                match item {
                    Value::Object(map) if !map.is_empty() => {
                        let nested = yaml_emit_object(map, indent + 2);
                        let mut iter = nested.lines();
                        if let Some(first) = iter.next() {
                            lines.push(format!("{}- {}", pad, first.trim_start()));
                            for rest in iter {
                                lines.push(rest.to_string());
                            }
                        }
                    }
                    Value::Array(inner) if !inner.is_empty() => {
                        let nested = yaml_emit_value(item, indent + 2);
                        lines.push(format!("{}-\n{}", pad, nested));
                    }
                    _ => {
                        lines.push(format!("{}- {}", pad, yaml_emit_value(item, indent + 2)));
                    }
                }
            }
            lines.join("\n")
        }
        Value::Object(map) => {
            if map.is_empty() {
                "{}".to_string()
            } else {
                yaml_emit_object(map, indent)
            }
        }
    }
}

fn yaml_emit_object(map: &serde_json::Map<String, Value>, indent: usize) -> String {
    let pad = " ".repeat(indent);
    let mut lines = Vec::with_capacity(map.len());
    for (k, v) in map {
        let key = yaml_format_key(k);
        match v {
            Value::Object(sub) if !sub.is_empty() => {
                lines.push(format!("{}{}:", pad, key));
                lines.push(yaml_emit_object(sub, indent + 2));
            }
            Value::Array(arr) if !arr.is_empty() => {
                lines.push(format!("{}{}:", pad, key));
                lines.push(yaml_emit_value(v, indent + 2));
            }
            _ => {
                lines.push(format!("{}{}: {}", pad, key, yaml_emit_value(v, indent + 2)));
            }
        }
    }
    lines.join("\n")
}

pub fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Strip illegal XML 1.0 control characters.
            '\u{00}'..='\u{08}' | '\u{0B}' | '\u{0C}' | '\u{0E}'..='\u{1F}' => {}
            other => out.push(other),
        }
    }
    out
}

fn sanitize_xml_tag(tag: &str) -> String {
    if tag.is_empty() || tag.chars().all(|c| c.is_ascii_digit()) {
        return "oneConnection".to_string();
    }
    let mut out = String::with_capacity(tag.len());
    for (idx, ch) in tag.chars().enumerate() {
        let valid_start = ch.is_ascii_alphabetic() || ch == '_';
        let valid_rest = ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.');
        if (idx == 0 && !valid_start) || (idx > 0 && !valid_rest) {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    out
}

pub fn value_to_xml(value: &Value, tag: &str, indent: usize) -> String {
    let safe_tag = sanitize_xml_tag(tag);
    let pad = " ".repeat(indent);
    match value {
        Value::Null => format!("{}<{}>TYPE_NULL</{}>\n", pad, safe_tag, safe_tag),
        Value::Bool(b) => format!("{}<{}>{}</{}>\n", pad, safe_tag, b, safe_tag),
        Value::Number(n) => format!("{}<{}>{}</{}>\n", pad, safe_tag, n, safe_tag),
        Value::String(s) => {
            if s.is_empty() {
                format!("{}<{}>EMPTY_STRING</{}>\n", pad, safe_tag, safe_tag)
            } else {
                format!("{}<{}>{}</{}>\n", pad, safe_tag, xml_escape(s), safe_tag)
            }
        }
        Value::Array(arr) => {
            if arr.is_empty() {
                format!("{}<{}>EMPTY_ARRAY</{}>\n", pad, safe_tag, safe_tag)
            } else {
                let mut out = String::new();
                for item in arr {
                    out.push_str(&value_to_xml(item, &safe_tag, indent));
                }
                out
            }
        }
        Value::Object(map) => {
            if map.is_empty() {
                format!("{}<{}>EMPTY_OBJECT</{}>\n", pad, safe_tag, safe_tag)
            } else {
                let mut out = format!("{}<{}>\n", pad, safe_tag);
                for (k, v) in map {
                    out.push_str(&value_to_xml(v, k, indent + 2));
                }
                out.push_str(&format!("{}</{}>\n", pad, safe_tag));
                out
            }
        }
    }
}

fn col_index_to_letters(mut index: usize) -> String {
    let mut chars = Vec::new();
    loop {
        chars.push((b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    chars.into_iter().rev().collect()
}

pub fn build_worksheet_xml(rows: &[Vec<Value>]) -> String {
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>",
    );
    for (r_idx, row) in rows.iter().enumerate() {
        let row_num = r_idx + 1;
        xml.push_str(&format!("<row r=\"{}\">", row_num));
        for (c_idx, cell) in row.iter().enumerate() {
            let cell_ref = format!("{}{}", col_index_to_letters(c_idx), row_num);
            match cell {
                Value::Null => {}
                Value::Number(n) => {
                    xml.push_str(&format!("<c r=\"{}\" t=\"n\"><v>{}</v></c>", cell_ref, n));
                }
                Value::Bool(b) => {
                    xml.push_str(&format!(
                        "<c r=\"{}\" t=\"b\"><v>{}</v></c>",
                        cell_ref,
                        if *b { 1 } else { 0 }
                    ));
                }
                Value::String(s) => {
                    xml.push_str(&format!(
                        "<c r=\"{}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                        cell_ref,
                        xml_escape(s)
                    ));
                }
                other => {
                    let s = serde_json::to_string(other).unwrap_or_default();
                    xml.push_str(&format!(
                        "<c r=\"{}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                        cell_ref,
                        xml_escape(&s)
                    ));
                }
            }
        }
        xml.push_str("</row>");
    }
    xml.push_str("</sheetData></worksheet>");
    xml
}

struct ZipEntryMeta {
    name: String,
    crc: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    offset: u32,
}

/// Writes a minimal valid ZIP archive containing UTF-8 XML entries (deflate method 8).
pub fn write_zip_archive(path: &Path, entries: &[(&str, &[u8])]) -> Result<(), String> {
    let file = File::create(path)
        .map_err(|err| format!("Failed to create xlsx file '{}': {}", path.display(), err))?;
    let mut writer = BufWriter::new(file);
    let mut metas = Vec::with_capacity(entries.len());
    let mut offset: u32 = 0;

    for (name, data) in entries {
        let crc = crc32(data);
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder
            .write_all(data)
            .map_err(|err| format!("Failed to compress zip entry '{}': {}", name, err))?;
        let compressed = encoder
            .finish()
            .map_err(|err| format!("Failed to finish zip entry '{}': {}", name, err))?;

        let name_bytes = name.as_bytes();
        let uncomp_len = data.len() as u32;
        let comp_len = compressed.len() as u32;

        // Local file header
        writer.write_all(&0x04034b50u32.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&20u16.to_le_bytes()).map_err(io_err)?; // version needed
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // flags
        writer.write_all(&8u16.to_le_bytes()).map_err(io_err)?; // deflate
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // mod time
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // mod date
        writer.write_all(&crc.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&comp_len.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&uncomp_len.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&(name_bytes.len() as u16).to_le_bytes()).map_err(io_err)?;
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // extra len
        writer.write_all(name_bytes).map_err(io_err)?;
        writer.write_all(&compressed).map_err(io_err)?;

        metas.push(ZipEntryMeta {
            name: (*name).to_string(),
            crc,
            compressed_size: comp_len,
            uncompressed_size: uncomp_len,
            offset,
        });
        offset = offset
            .checked_add(30 + name_bytes.len() as u32 + comp_len)
            .ok_or_else(|| "XLSX archive exceeds 4GB ZIP32 limit".to_string())?;
    }

    let cd_start = offset;
    let mut cd_size: u32 = 0;
    for meta in &metas {
        let name_bytes = meta.name.as_bytes();
        // Central directory header
        writer.write_all(&0x02014b50u32.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&20u16.to_le_bytes()).map_err(io_err)?; // version made by
        writer.write_all(&20u16.to_le_bytes()).map_err(io_err)?; // version needed
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // flags
        writer.write_all(&8u16.to_le_bytes()).map_err(io_err)?; // deflate
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // mod time
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // mod date
        writer.write_all(&meta.crc.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&meta.compressed_size.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&meta.uncompressed_size.to_le_bytes()).map_err(io_err)?;
        writer.write_all(&(name_bytes.len() as u16).to_le_bytes()).map_err(io_err)?;
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // extra len
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // comment len
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // disk start
        writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // internal attr
        writer.write_all(&0u32.to_le_bytes()).map_err(io_err)?; // external attr
        writer.write_all(&meta.offset.to_le_bytes()).map_err(io_err)?;
        writer.write_all(name_bytes).map_err(io_err)?;
        cd_size += 46 + name_bytes.len() as u32;
    }

    // End of central directory record
    let count = metas.len() as u16;
    writer.write_all(&0x06054b50u32.to_le_bytes()).map_err(io_err)?;
    writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // disk number
    writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // cd disk
    writer.write_all(&count.to_le_bytes()).map_err(io_err)?;
    writer.write_all(&count.to_le_bytes()).map_err(io_err)?;
    writer.write_all(&cd_size.to_le_bytes()).map_err(io_err)?;
    writer.write_all(&cd_start.to_le_bytes()).map_err(io_err)?;
    writer.write_all(&0u16.to_le_bytes()).map_err(io_err)?; // comment len

    writer.flush().map_err(io_err)?;
    Ok(())
}

pub fn write_xlsx_sheets(path: &Path, sheets: &[(String, Vec<Vec<Value>>)]) -> Result<(), String> {
    let mut sheet_overrides = String::new();
    let mut workbook_sheets = String::new();
    let mut workbook_rels = String::new();
    let mut sheet_files: Vec<(String, String)> = Vec::with_capacity(sheets.len());

    for (idx, (name, rows)) in sheets.iter().enumerate() {
        let num = idx + 1;
        let part_name = format!("xl/worksheets/sheet{}.xml", num);
        sheet_overrides.push_str(&format!(
            "<Override PartName=\"/{}\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>",
            part_name
        ));
        workbook_sheets.push_str(&format!(
            "<sheet name=\"{}\" sheetId=\"{}\" r:id=\"rId{}\"/>",
            xml_escape(name),
            num,
            num
        ));
        workbook_rels.push_str(&format!(
            "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{}.xml\"/>",
            num, num
        ));
        sheet_files.push((part_name, build_worksheet_xml(rows)));
    }

    let styles_rid = sheets.len() + 1;
    workbook_rels.push_str(&format!(
        "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        styles_rid
    ));

    let content_types = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
         <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
         <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
         <Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>\
         <Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>\
         {}</Types>",
        sheet_overrides
    );
    let root_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>\
        </Relationships>";
    let workbook_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
         <sheets>{}</sheets></workbook>",
        workbook_sheets
    );
    let workbook_rels_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
         {}</Relationships>",
        workbook_rels
    );
    let styles_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">\
        <fonts count=\"1\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts>\
        <fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills>\
        <borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders>\
        <cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>\
        <cellXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/></cellXfs>\
        </styleSheet>";

    let mut entries: Vec<(&str, &[u8])> = vec![
        ("[Content_Types].xml", content_types.as_bytes()),
        ("_rels/.rels", root_rels.as_bytes()),
        ("xl/workbook.xml", workbook_xml.as_bytes()),
        ("xl/_rels/workbook.xml.rels", workbook_rels_xml.as_bytes()),
        ("xl/styles.xml", styles_xml.as_bytes()),
    ];
    for (part_name, body) in &sheet_files {
        entries.push((part_name.as_str(), body.as_bytes()));
    }
    write_zip_archive(path, &entries)
}

fn io_err(err: std::io::Error) -> String {
    err.to_string()
}

fn fetch_all_messages_for_connection<F>(
    db: &Database,
    conn_id: &str,
    mut on_batch: F,
) -> Result<(), String>
where
    F: FnMut(&[Value]) -> Result<(), String>,
{
    let mut last_create_at: Option<String> = None;
    let mut last_id: Option<String> = None;
    loop {
        let batch = db.fetch_messages_batch(
            conn_id,
            last_create_at.as_deref(),
            last_id.as_deref(),
            EXPORT_BATCH_SIZE,
        )?;
        if batch.is_empty() {
            break;
        }
        if let Some(last) = batch.last() {
            last_create_at = last
                .get("createAt")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            last_id = last
                .get("id")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
        }
        let finished = batch.len() < EXPORT_BATCH_SIZE;
        on_batch(&batch)?;
        if finished {
            break;
        }
    }
    Ok(())
}

pub fn write_export_to_path<F>(
    db: &Database,
    path: &Path,
    format: &str,
    connection_id: Option<&str>,
    on_progress: F,
) -> Result<(), String>
where
    F: Fn(f64),
{
    let fmt = ExportFormat::parse(format)?;
    let connections = db.get_connections_for_export(connection_id)?;
    let collections = if fmt == ExportFormat::Json {
        db.get_collections_for_export(connection_id)?
    } else {
        Vec::new()
    };

    if connections.is_empty() && collections.is_empty() {
        return Err("No data to export".to_string());
    }

    let conn_ids: Vec<String> = connections
        .iter()
        .filter_map(|c| c.get("id").and_then(Value::as_str).map(ToOwned::to_owned))
        .collect();
    let total_messages = db.count_messages_by_connections(&conn_ids)?;
    let mut processed: u64 = 0;
    let mut report = |delta: usize| {
        processed += delta as u64;
        if total_messages > 0 {
            on_progress((processed as f64 / total_messages as f64).clamp(0.0, 1.0));
        }
    };
    on_progress(0.0);

    match fmt {
        ExportFormat::Json => {
            let file = File::create(path).map_err(|err| format!("Failed to create '{}': {}", path.display(), err))?;
            let mut w = BufWriter::new(file);
            w.write_all(b"[\n").map_err(io_err)?;
            let mut first_item = true;
            for collection in &collections {
                if !first_item {
                    w.write_all(b",\n").map_err(io_err)?;
                }
                first_item = false;
                let json = serde_json::to_string_pretty(collection).map_err(|e| e.to_string())?;
                write_indented(&mut w, &json, 2)?;
            }
            for conn in &connections {
                if !first_item {
                    w.write_all(b",\n").map_err(io_err)?;
                }
                first_item = false;
                let conn_id = conn.get("id").and_then(Value::as_str).unwrap_or_default();
                w.write_all(b"  {\n").map_err(io_err)?;
                if let Some(obj) = conn.as_object() {
                    for (k, v) in obj {
                        if k == "messages" {
                            continue;
                        }
                        let val_json = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
                        w.write_all(format!("    \"{}\": ", k).as_bytes()).map_err(io_err)?;
                        write_indented_rest(&mut w, &val_json, 4)?;
                        w.write_all(b",\n").map_err(io_err)?;
                    }
                }
                w.write_all(b"    \"messages\": [\n").map_err(io_err)?;
                let mut first_msg = true;
                fetch_all_messages_for_connection(db, conn_id, |batch| {
                    for msg in batch {
                        if !first_msg {
                            w.write_all(b",\n").map_err(io_err)?;
                        }
                        first_msg = false;
                        let msg_json = serde_json::to_string_pretty(msg).map_err(|e| e.to_string())?;
                        write_indented(&mut w, &msg_json, 6)?;
                    }
                    report(batch.len());
                    Ok(())
                })?;
                w.write_all(b"\n    ]\n  }").map_err(io_err)?;
            }
            w.write_all(b"\n]\n").map_err(io_err)?;
            w.flush().map_err(io_err)?;
        }
        ExportFormat::Yaml => {
            let mut all = Vec::with_capacity(connections.len());
            for conn in &connections {
                let conn_id = conn.get("id").and_then(Value::as_str).unwrap_or_default();
                let mut messages = Vec::new();
                fetch_all_messages_for_connection(db, conn_id, |batch| {
                    messages.extend_from_slice(batch);
                    report(batch.len());
                    Ok(())
                })?;
                let mut cloned = conn.clone();
                if let Some(obj) = cloned.as_object_mut() {
                    obj.insert("messages".to_string(), Value::Array(messages));
                }
                all.push(cloned);
            }
            let yaml = format!("{}\n", yaml_emit_value(&Value::Array(all), 0));
            std::fs::write(path, yaml.as_bytes())
                .map_err(|err| format!("Failed to write '{}': {}", path.display(), err))?;
        }
        ExportFormat::Xml => {
            let file = File::create(path).map_err(|err| format!("Failed to create '{}': {}", path.display(), err))?;
            let mut w = BufWriter::new(file);
            w.write_all(b"<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<root>\n")
                .map_err(io_err)?;
            for conn in &connections {
                let conn_id = conn.get("id").and_then(Value::as_str).unwrap_or_default();
                let mut messages = Vec::new();
                fetch_all_messages_for_connection(db, conn_id, |batch| {
                    messages.extend_from_slice(batch);
                    report(batch.len());
                    Ok(())
                })?;
                let mut cloned = conn.clone();
                if let Some(obj) = cloned.as_object_mut() {
                    obj.insert("messages".to_string(), Value::Array(messages));
                }
                let xml = value_to_xml(&cloned, "oneConnection", 2);
                w.write_all(xml.as_bytes()).map_err(io_err)?;
            }
            w.write_all(b"</root>\n").map_err(io_err)?;
            w.flush().map_err(io_err)?;
        }
        ExportFormat::Csv => {
            let file = File::create(path).map_err(|err| format!("Failed to create '{}': {}", path.display(), err))?;
            let mut w = BufWriter::new(file);
            w.write_all(csv_header_line().as_bytes()).map_err(io_err)?;
            w.write_all(b"\n").map_err(io_err)?;
            for conn in &connections {
                let conn_id = conn.get("id").and_then(Value::as_str).unwrap_or_default();
                fetch_all_messages_for_connection(db, conn_id, |batch| {
                    for msg in batch {
                        let line = message_to_csv_row(conn, msg);
                        w.write_all(line.as_bytes()).map_err(io_err)?;
                        w.write_all(b"\n").map_err(io_err)?;
                    }
                    report(batch.len());
                    Ok(())
                })?;
            }
            w.flush().map_err(io_err)?;
        }
        ExportFormat::Excel => {
            let mut sheets = Vec::with_capacity(connections.len());
            for (idx, conn) in connections.iter().enumerate() {
                let conn_id = conn.get("id").and_then(Value::as_str).unwrap_or_default();
                let mut rows: Vec<Vec<Value>> = Vec::new();
                rows.push(
                    EXCEL_HEADERS
                        .iter()
                        .map(|h| Value::String((*h).to_string()))
                        .collect(),
                );
                fetch_all_messages_for_connection(db, conn_id, |batch| {
                    for msg in batch {
                        rows.push(message_field_values(conn, msg, false));
                    }
                    report(batch.len());
                    Ok(())
                })?;
                sheets.push((format!("Connection_{}", idx + 1), rows));
            }
            write_xlsx_sheets(path, &sheets)?;
        }
    }

    on_progress(1.0);
    Ok(())
}

fn write_indented<W: Write>(writer: &mut W, text: &str, indent: usize) -> Result<(), String> {
    let spaces = " ".repeat(indent);
    for (idx, line) in text.split('\n').enumerate() {
        if idx > 0 {
            writer.write_all(b"\n").map_err(io_err)?;
        }
        if !line.is_empty() {
            writer.write_all(spaces.as_bytes()).map_err(io_err)?;
            writer.write_all(line.as_bytes()).map_err(io_err)?;
        }
    }
    Ok(())
}

fn write_indented_rest<W: Write>(writer: &mut W, text: &str, indent: usize) -> Result<(), String> {
    let spaces = " ".repeat(indent);
    for (idx, line) in text.split('\n').enumerate() {
        if idx > 0 {
            writer.write_all(b"\n").map_err(io_err)?;
            writer.write_all(spaces.as_bytes()).map_err(io_err)?;
        }
        writer.write_all(line.as_bytes()).map_err(io_err)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::DeflateDecoder;
    use serde_json::json;
    use std::io::Read;
    use uuid::Uuid;

    #[test]
    fn csv_escapes_rfc4180_and_formats_row() {
        assert_eq!(csv_escape_field("plain"), "plain");
        assert_eq!(csv_escape_field("a,b"), "\"a,b\"");
        assert_eq!(csv_escape_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_escape_field("line1\nline2"), "\"line1\nline2\"");

        let conn = json!({ "clientId": "c1", "name": "Demo, Conn" });
        let msg = json!({
            "topic": "sensors/temp",
            "payload": "{\"v\":22.5}",
            "qos": 1,
            "retain": false,
            "out": true,
            "createAt": "2026-01-01 00:00:00:000",
            "properties": {
                "contentType": "application/json",
                "userProperties": { "env": "prod" }
            }
        });
        let row = message_to_csv_row(&conn, &msg);
        assert!(row.starts_with("c1,\"Demo, Conn\",sensors/temp,"));
        assert!(row.contains(",1,false,publish,2026-01-01 00:00:00:000,"));
        assert!(row.contains("application/json"));
    }

    #[test]
    fn yaml_emitter_handles_nested_and_special_strings() {
        let value = json!([
            {
                "clientId": "c1",
                "empty": "",
                "flag": "true",
                "nested": { "k": "v: 1" },
                "tags": ["alpha", "beta"]
            }
        ]);
        let yaml = yaml_emit_value(&value, 0);
        assert!(yaml.contains("- clientId: c1"));
        assert!(yaml.contains("empty: \"\""));
        assert!(yaml.contains("flag: \"true\""));
        assert!(yaml.contains("k: \"v: 1\""));
        assert!(yaml.contains("- alpha"));
    }

    #[test]
    fn xml_emitter_escapes_and_marks_special_types() {
        let value = json!({
            "name": "<tag & \"val\">",
            "empty": "",
            "missing": null,
            "arr": [],
            "obj": {}
        });
        let xml = value_to_xml(&value, "oneConnection", 0);
        assert!(xml.contains("&lt;tag &amp; &quot;val&quot;&gt;"));
        assert!(xml.contains("<empty>EMPTY_STRING</empty>"));
        assert!(xml.contains("<missing>TYPE_NULL</missing>"));
        assert!(xml.contains("<arr>EMPTY_ARRAY</arr>"));
        assert!(xml.contains("<obj>EMPTY_OBJECT</obj>"));
    }

    #[test]
    fn xlsx_writer_produces_valid_zip_with_xml_entries() {
        let path = std::env::temp_dir().join(format!("mqttx-export-test-{}.xlsx", Uuid::new_v4()));
        let rows = vec![
            vec![json!("client_id"), json!("topic"), json!("qos")],
            vec![json!("c1"), json!("a/b"), json!(1)],
        ];
        write_xlsx_sheets(&path, &[("Connection_1".to_string(), rows)]).expect("write xlsx");

        let bytes = std::fs::read(&path).expect("read xlsx");
        let _ = std::fs::remove_file(&path);

        // Verify local file header signature and inflate the first entry ([Content_Types].xml).
        assert_eq!(&bytes[0..4], &0x04034b50u32.to_le_bytes());
        let comp_size = u32::from_le_bytes(bytes[18..22].try_into().unwrap()) as usize;
        let name_len = u16::from_le_bytes(bytes[26..28].try_into().unwrap()) as usize;
        let extra_len = u16::from_le_bytes(bytes[28..30].try_into().unwrap()) as usize;
        let name = std::str::from_utf8(&bytes[30..30 + name_len]).unwrap();
        assert_eq!(name, "[Content_Types].xml");

        let data_start = 30 + name_len + extra_len;
        let mut decoder = DeflateDecoder::new(&bytes[data_start..data_start + comp_size]);
        let mut inflated = String::new();
        decoder.read_to_string(&mut inflated).expect("inflate entry");
        assert!(inflated.contains("xl/worksheets/sheet1.xml"));

        // Verify End of Central Directory signature near the end.
        assert_eq!(&bytes[bytes.len() - 22..bytes.len() - 18], &0x06054b50u32.to_le_bytes());
    }
}
