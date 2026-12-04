use std::hash::{DefaultHasher, Hasher};

use collab_document::blocks::{Block, BlockAction, DocumentData, DocumentMeta};
use collab_document::document::Document;
use hyper_error::{ErrorCode, HyperError, HyperResult};
use serde_json::Value;

use crate::entities::{BlockPB, ChildrenPB, DocumentDataPB, MetaPB};

fn hash_str(hasher: &mut DefaultHasher, value: &str) {
  hasher.write_usize(value.len());
  hasher.write(value.as_bytes());
}

/// Hashes JSON with object keys in sorted order: block data and text deltas are maps whose serialized key order
/// changes from one read to the next.
fn hash_json(hasher: &mut DefaultHasher, value: &Value) {
  match value {
    Value::Null => hasher.write_u8(0),
    Value::Bool(flag) => {
      hasher.write_u8(1);
      hasher.write_u8(*flag as u8);
    },
    Value::Number(number) => {
      hasher.write_u8(2);
      hash_str(hasher, &number.to_string());
    },
    Value::String(text) => {
      hasher.write_u8(3);
      hash_str(hasher, text);
    },
    Value::Array(items) => {
      hasher.write_u8(4);
      hasher.write_usize(items.len());
      items.iter().for_each(|item| hash_json(hasher, item));
    },
    Value::Object(map) => {
      hasher.write_u8(5);
      let mut entries = map.iter().collect::<Vec<_>>();
      entries.sort_by(|a, b| a.0.cmp(b.0));
      hasher.write_usize(entries.len());
      for (key, item) in entries {
        hash_str(hasher, key);
        hash_json(hasher, item);
      }
    },
  }
}

fn hash_document(hasher: &mut DefaultHasher, data: &DocumentData) {
  hash_str(hasher, &data.page_id);
  let mut blocks = data.blocks.values().collect::<Vec<_>>();
  blocks.sort_by(|a, b| a.id.cmp(&b.id));
  hasher.write_usize(blocks.len());
  for block in blocks {
    hash_str(hasher, &block.id);
    hash_str(hasher, &block.ty);
    hash_str(hasher, &block.parent);
    hash_str(hasher, &block.children);
    hash_str(hasher, block.external_id.as_deref().unwrap_or("\u{0}"));
    hash_str(hasher, block.external_type.as_deref().unwrap_or("\u{0}"));
    let mut fields = block.data.iter().collect::<Vec<_>>();
    fields.sort_by(|a, b| a.0.cmp(b.0));
    hasher.write_usize(fields.len());
    for (key, value) in fields {
      hash_str(hasher, key);
      hash_json(hasher, value);
    }
  }
  let mut children = data.meta.children_map.iter().collect::<Vec<_>>();
  children.sort_by(|a, b| a.0.cmp(b.0));
  hasher.write_usize(children.len());
  for (id, list) in children {
    hash_str(hasher, id);
    hasher.write_usize(list.len());
    list.iter().for_each(|child| hash_str(hasher, child));
  }
  let mut texts = data
    .meta
    .text_map
    .iter()
    .flatten()
    .collect::<Vec<_>>();
  texts.sort_by(|a, b| a.0.cmp(b.0));
  hasher.write_usize(texts.len());
  for (id, delta) in texts {
    hash_str(hasher, id);
    match serde_json::from_str::<Value>(delta) {
      Ok(value) => hash_json(hasher, &value),
      Err(_) => hash_str(hasher, delta),
    }
  }
}

/// The revision of a document's content: equal for equal blocks, children and texts, whatever order the maps are
/// read in, and different after any change to them (including deletions, which do not advance a CRDT state vector).
pub fn document_revision(data: &DocumentData) -> String {
  let mut first = DefaultHasher::new();
  hash_document(&mut first, data);
  let mut second = DefaultHasher::new();
  second.write_u64(0x9e37_79b9_7f4a_7c15);
  hash_document(&mut second, data);
  format!("{:016x}{:016x}", first.finish(), second.finish())
}

/// Applies `actions` only when the document still has `expected_revision` (when given). Callers hold the
/// document's write lock, so the check and the change are one step for every other editor of the document.
pub fn apply_actions_at_revision(
  document: &mut Document,
  expected_revision: Option<&str>,
  actions: Vec<BlockAction>,
) -> HyperResult<()> {
  if let Some(expected) = expected_revision {
    let current = document_revision(&document.get_document_data()?);
    if current != expected {
      return Err(HyperError::new(
        ErrorCode::Conflict,
        "The document changed since it was read; nothing was applied.",
      ));
    }
  }
  document.apply_action(actions)?;
  Ok(())
}

impl From<DocumentData> for DocumentDataPB {
  fn from(data: DocumentData) -> Self {
    let revision = document_revision(&data);
    let blocks = data
      .blocks
      .into_iter()
      .map(|(id, block)| (id, block.into()))
      .collect();

    let children_map = data
      .meta
      .children_map
      .into_iter()
      .map(|(id, children)| (id, children.into()))
      .collect();

    let text_map = data.meta.text_map.unwrap_or_default();

    let page_id = data.page_id;

    Self {
      page_id,
      blocks,
      meta: MetaPB {
        children_map,
        text_map,
      },
      revision,
    }
  }
}

impl From<DocumentDataPB> for DocumentData {
  fn from(data: DocumentDataPB) -> Self {
    let blocks = data
      .blocks
      .into_iter()
      .map(|(id, block)| (id, block.into()))
      .collect();

    let children_map = data
      .meta
      .children_map
      .into_iter()
      .map(|(id, children)| (id, children.children))
      .collect();

    let text_map = data.meta.text_map;
    let page_id = data.page_id;

    DocumentData {
      page_id,
      blocks,
      meta: DocumentMeta {
        children_map,
        text_map: Some(text_map),
      },
    }
  }
}

impl From<Block> for BlockPB {
  fn from(block: Block) -> Self {
    Self {
      id: block.id,
      ty: block.ty,
      data: serde_json::to_string(&block.data).unwrap_or_default(),
      parent_id: block.parent,
      children_id: block.children,
      external_id: block.external_id,
      external_type: block.external_type,
    }
  }
}

impl From<Vec<String>> for ChildrenPB {
  fn from(children: Vec<String>) -> Self {
    Self { children }
  }
}
