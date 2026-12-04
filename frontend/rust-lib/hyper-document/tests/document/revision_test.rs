// Compare-and-apply for ApplyAction: a writer that computed its actions from one revision of a document must not
// apply them over an edit that landed after its read (an ApplyTextDeltaEvent from the open editor, for example).
use std::collections::HashMap;

use collab_document::blocks::{Block, BlockAction, BlockActionPayload, BlockActionType};
use collab_document::document_data::PARAGRAPH_BLOCK_TYPE;
use hyper_document::document_data::{apply_actions_at_revision, document_revision};
use hyper_document::entities::DocumentDataPB;
use hyper_error::ErrorCode;

use crate::document::util;
use crate::document::util::gen_id;

fn insert_paragraph(page_id: &str) -> (String, BlockAction) {
  let id = gen_id();
  let block = Block {
    id: id.clone(),
    ty: PARAGRAPH_BLOCK_TYPE.to_string(),
    parent: page_id.to_string(),
    children: gen_id(),
    external_id: None,
    external_type: None,
    data: HashMap::new(),
  };
  let action = BlockAction {
    action: BlockActionType::Insert,
    payload: BlockActionPayload {
      block: Some(block),
      parent_id: Some(page_id.to_string()),
      prev_id: None,
      delta: None,
      text_id: None,
    },
  };
  (id, action)
}

#[tokio::test]
async fn revision_is_stable_and_returned_with_document_data() {
  let (_, document, _) = util::create_and_open_empty_document().await;
  let data = document.read().await.get_document_data().unwrap();
  let first = document_revision(&data);
  let again = document_revision(&document.read().await.get_document_data().unwrap());
  assert_eq!(first, again);
  assert_eq!(first.len(), 32);
  assert_eq!(DocumentDataPB::from(data).revision, first);
}

#[tokio::test]
async fn applies_when_the_revision_matches() {
  let (_, document, page_id) = util::create_and_open_empty_document().await;
  let revision = document_revision(&document.read().await.get_document_data().unwrap());
  let (id, action) = insert_paragraph(&page_id);
  apply_actions_at_revision(&mut *document.write().await, Some(&revision), vec![action]).unwrap();
  assert!(document.read().await.get_block(&id).is_some());
  let after = document_revision(&document.read().await.get_document_data().unwrap());
  assert_ne!(after, revision);
}

#[tokio::test]
async fn refuses_after_a_text_edit_and_applies_nothing() {
  let (_, document, page_id) = util::create_and_open_empty_document().await;
  let (text_block, insert) = insert_paragraph(&page_id);
  apply_actions_at_revision(&mut *document.write().await, None, vec![insert]).unwrap();
  let text_id = gen_id();
  document
    .write()
    .await
    .apply_text_delta(&text_id, r#"[{"insert":"Owner text"}]"#.to_string());
  let read = document_revision(&document.read().await.get_document_data().unwrap());

  // Another editor types into the text after the read.
  document
    .write()
    .await
    .apply_text_delta(&text_id, r#"[{"insert":"NATIVE "}]"#.to_string());
  let (id, action) = insert_paragraph(&page_id);
  let error = apply_actions_at_revision(&mut *document.write().await, Some(&read), vec![action]).unwrap_err();
  assert_eq!(error.code, ErrorCode::Conflict);
  assert!(document.read().await.get_block(&id).is_none());
  assert!(document.read().await.get_block(&text_block).is_some());

  // A deletion changes the revision too, although it does not advance the CRDT state vector.
  let before_delete = document_revision(&document.read().await.get_document_data().unwrap());
  document
    .write()
    .await
    .apply_text_delta(&text_id, r#"[{"delete":3}]"#.to_string());
  let after_delete = document_revision(&document.read().await.get_document_data().unwrap());
  assert_ne!(before_delete, after_delete);
  let (id, action) = insert_paragraph(&page_id);
  let error = apply_actions_at_revision(&mut *document.write().await, Some(&before_delete), vec![action]).unwrap_err();
  assert_eq!(error.code, ErrorCode::Conflict);
  assert!(document.read().await.get_block(&id).is_none());
}
