use chrono::{Days, Local};
use collab_integrate::{CollabKVAction, CollabKVDB, PersistenceError};
use collab_plugins::local_storage::kv::KVTransactionDB;
use dashmap::mapref::entry::Entry;
use dashmap::DashMap;
use hyper_error::HyperError;
use hyper_sqlite::ConnectionPool;
use hyper_sqlite::{DBConnection, Database};
use hyper_user_pub::entities::UserProfile;
use hyper_user_pub::sql::select_user_profile;
use lib_infra::file_util::unzip_and_replace;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Weak;
use std::{fs, io, sync::Arc};
use tracing::{error, event, info, instrument};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub trait UserDBPath: Send + Sync + 'static {
  fn sqlite_db_path(&self, uid: i64) -> PathBuf;
  fn collab_db_path(&self, uid: i64) -> PathBuf;
  fn collab_db_history(&self, uid: i64, create_if_not_exist: bool) -> std::io::Result<PathBuf>;
}

pub struct UserDB {
  paths: Box<dyn UserDBPath>,
  sqlite_map: DashMap<i64, Database>,
  collab_db_map: DashMap<i64, Arc<CollabKVDB>>,
}

impl UserDB {
  pub fn new(paths: impl UserDBPath) -> Self {
    Self {
      paths: Box::new(paths),
      sqlite_map: Default::default(),
      collab_db_map: Default::default(),
    }
  }

  /// Performs a conditional backup or restoration of the collaboration database (CollabDB) for a specific user.
  #[instrument(level = "debug", skip_all)]
  pub fn backup(&self, uid: i64, workspace_id: &str) {
    // Obtain the path for the collaboration database.
    let collab_db_path = self.paths.collab_db_path(uid);

    // Obtain the history folder path, proceed if successful.
    if let Ok(history_folder) = self.paths.collab_db_history(uid, true) {
      // Initialize the backup utility for the collaboration database.
      let zip_backup = CollabDBZipBackup::new(collab_db_path.clone(), history_folder);
      if collab_db_path.exists() {
        // Validate the existing collaboration database.
        let result = self.open_collab_db(collab_db_path, uid);
        let is_ok = validate_collab_db(result, uid, workspace_id);
        if is_ok {
          // If database is valid, update the shared map and initiate backup.
          // Asynchronous backup operation.
          tokio::spawn(async move {
            if let Err(err) = tokio::task::spawn_blocking(move || zip_backup.backup()).await {
              error!("Backup of collab db failed: {:?}", err);
            }
          });
        }
      }
    }
  }

  #[cfg(debug_assertions)]
  pub fn get_collab_backup_list(&self, uid: i64) -> Vec<String> {
    let collab_db_path = self.paths.collab_db_path(uid);
    if let Ok(history_folder) = self.paths.collab_db_history(uid, true) {
      return CollabDBZipBackup::new(collab_db_path.clone(), history_folder)
        .get_backup_list()
        .unwrap_or_default();
    }
    vec![]
  }

  /// Close the database connection for the user.
  pub(crate) fn close(&self, user_id: i64) -> Result<(), HyperError> {
    if self.sqlite_map.remove(&user_id).is_some() {
      tracing::trace!("close sqlite db for user {}", user_id);
    }

    if let Some((_, db)) = self.collab_db_map.remove(&user_id) {
      tracing::trace!("close collab db for user {}", user_id);
      let _ = db.flush();
      drop(db);
    }
    Ok(())
  }

  pub(crate) fn get_connection(&self, user_id: i64) -> Result<DBConnection, HyperError> {
    let conn = self.get_pool(user_id)?.get()?;
    Ok(conn)
  }

  pub(crate) fn get_pool(&self, user_id: i64) -> Result<Arc<ConnectionPool>, HyperError> {
    let pool = self.open_sqlite_db(self.paths.sqlite_db_path(user_id), user_id)?;
    Ok(pool)
  }

  pub(crate) fn get_collab_db(&self, user_id: i64) -> Result<Weak<CollabKVDB>, HyperError> {
    let collab_db = self.open_collab_db(self.paths.collab_db_path(user_id), user_id)?;
    Ok(Arc::downgrade(&collab_db))
  }

  pub fn open_sqlite_db(
    &self,
    db_path: impl AsRef<Path>,
    user_id: i64,
  ) -> Result<Arc<ConnectionPool>, HyperError> {
    match self.sqlite_map.entry(user_id) {
      Entry::Occupied(e) => Ok(e.get().get_pool()),
      Entry::Vacant(e) => {
        tracing::debug!("open sqlite db {} at path: {:?}", user_id, db_path.as_ref());
        let db = hyper_sqlite::init(&db_path).map_err(|e| {
          HyperError::internal().with_context(format!("open user db failed, {:?}", e))
        })?;
        let pool = db.get_pool();
        e.insert(db);
        Ok(pool)
      },
    }
  }

  pub fn get_user_profile(
    &self,
    pool: &Arc<ConnectionPool>,
    uid: i64,
    workspace_id: &str,
  ) -> Result<UserProfile, HyperError> {
    let mut conn = pool.get()?;
    let profile = select_user_profile(uid, workspace_id, &mut conn)?;
    Ok(profile)
  }

  /// Open a collab db for the user. If the db is already opened, return the opened db.
  ///
  fn open_collab_db(
    &self,
    collab_db_path: impl AsRef<Path>,
    uid: i64,
  ) -> Result<Arc<CollabKVDB>, PersistenceError> {
    match self.collab_db_map.entry(uid) {
      Entry::Occupied(e) => Ok(e.get().clone()),
      Entry::Vacant(e) => {
        info!(
          "open collab db for user {} at path: {:?}",
          uid,
          collab_db_path.as_ref()
        );
        let db = match CollabKVDB::open(&collab_db_path) {
          Ok(db) => Ok(db),
          Err(err) => {
            error!("open collab db error, {:?}", err);
            Err(err)
          },
        }?;

        let db = Arc::new(db);
        e.insert(db.clone());
        Ok(db)
      },
    }
  }
}

pub struct CollabDBZipBackup {
  collab_db_path: PathBuf,
  history_folder: PathBuf,
}

impl CollabDBZipBackup {
  fn new(collab_db_path: PathBuf, history_folder: PathBuf) -> Self {
    Self {
      collab_db_path,
      history_folder,
    }
  }

  #[instrument(name = "backup_collab_db", skip_all, err)]
  pub fn backup(&self) -> io::Result<()> {
    let today_zip_file = self.history_folder.join(today_backup_file_name());
    remove_stale_temp_backups(&self.history_folder);

    // Skip only when today's ZIP can be restored. Older versions could leave an incomplete
    // ZIP at today's name; such a file is replaced once a new backup has been written.
    let needs_backup = if today_zip_file.exists() {
      let restorable = is_restorable_backup(&today_zip_file);
      if !restorable {
        info!("Replacing incomplete backup {:?}", today_zip_file);
      }
      !restorable
    } else {
      true
    };

    if needs_backup {
      event!(
        tracing::Level::INFO,
        "Backup collab db to {:?}",
        today_zip_file
      );
      self.write_backup(&today_zip_file)?;
    }

    // Clean up old backups
    if let Err(err) = self.clean_old_backups() {
      error!("Clean up old backups failed: {:?}", err);
    }

    Ok(())
  }

  /// Writes the backup to a temporary file next to `zip_file` and moves it to `zip_file` only
  /// when it is complete. On failure the temporary file is removed and `zip_file`, if it
  /// exists, is left as it was.
  fn write_backup(&self, zip_file: &Path) -> io::Result<()> {
    let temp_file = temp_backup_path(zip_file);
    let result = self
      .write_backup_with_retries(&temp_file)
      .and_then(|_| fs::rename(&temp_file, zip_file));
    if result.is_err() {
      let _ = fs::remove_file(&temp_file);
    }
    result
  }

  /// The database stays open during the backup, so it can flush or compact while its files
  /// are read. When that happens the copy may not match, and the backup is taken again.
  fn write_backup_with_retries(&self, temp_file: &Path) -> io::Result<()> {
    const ATTEMPTS: usize = 5;
    let mut attempt = 1;
    loop {
      match zip_open_collab_db(&self.collab_db_path, temp_file) {
        Ok(()) => return Ok(()),
        Err(err) if attempt < ATTEMPTS => {
          info!("Backup attempt {} of collab db failed: {}", attempt, err);
          attempt += 1;
          std::thread::sleep(std::time::Duration::from_millis(200));
        },
        Err(err) => return Err(err),
      }
    }
  }

  #[cfg(debug_assertions)]
  pub fn get_backup_list(&self) -> io::Result<Vec<String>> {
    let mut backups = Vec::new();
    for entry in fs::read_dir(&self.history_folder)? {
      let entry = entry?;
      let path = entry.path();
      if path.is_file() && path.extension().and_then(|s| s.to_str()) == Some("zip") {
        if let Some(file_name) = path.file_stem().and_then(|s| s.to_str()) {
          backups.push(file_name.to_string());
        }
      }
    }
    backups.sort();
    Ok(backups)
  }

  #[deprecated(note = "This function is deprecated", since = "0.7.1")]
  #[allow(dead_code)]
  fn restore_latest_backup(&self) -> io::Result<()> {
    let mut latest_zip: Option<(String, PathBuf)> = None;
    // When the history folder does not exist, there is no backup to restore
    if !self.history_folder.exists() {
      return Ok(());
    }

    for entry in fs::read_dir(&self.history_folder)? {
      let entry = entry?;
      let path = entry.path();
      if path.is_file() && path.extension().and_then(|s| s.to_str()) == Some("zip") {
        if let Some(file_name) = path.file_stem().and_then(|s| s.to_str()) {
          if let Some(timestamp_str) = file_name.split('_').last() {
            match latest_zip {
              Some((latest_timestamp, _)) if timestamp_str > latest_timestamp.as_str() => {
                latest_zip = Some((timestamp_str.to_string(), path));
              },
              None => latest_zip = Some((timestamp_str.to_string(), path)),
              _ => {},
            }
          }
        }
      }
    }

    if latest_zip.is_none() {
      return Ok(());
    }

    let restore_path = latest_zip
      .map(|(_, path)| path)
      .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "No backup folder found"))?;

    unzip_and_replace(&restore_path, &self.collab_db_path)
      .map_err(|err| io::Error::new(io::ErrorKind::Other, err))?;
    info!("Restore collab db from {:?}", restore_path);
    Ok(())
  }

  fn clean_old_backups(&self) -> io::Result<()> {
    let mut backups = Vec::new();
    let now = Local::now();
    match now.checked_sub_days(Days::new(10)) {
      None => {
        error!("Failed to calculate threshold date");
      },
      Some(threshold_date) => {
        // Collect all backup files
        for entry in fs::read_dir(&self.history_folder)? {
          let entry = entry?;
          let path = entry.path();
          if path.is_file() && path.extension().and_then(|s| s.to_str()) == Some("zip") {
            let filename = path
              .file_stem()
              .and_then(|s| s.to_str())
              .unwrap_or_default();
            let date_str = filename.split('_').last().unwrap_or("");
            backups.push((date_str.to_string(), path));
          }
        }

        // Sort backups by date (oldest first)
        backups.sort_by(|a, b| a.0.cmp(&b.0));

        // Remove backups older than 10 days
        let threshold_str = threshold_date.format(zip_time_format()).to_string();

        info!("Current backup: {:?}", backups.len());
        // If there are more than 10 backups, remove the oldest ones
        while backups.len() > 10 {
          if let Some((date_str, path)) = backups.first() {
            if date_str < &threshold_str {
              info!("Remove old backup file: {:?}", path);
              fs::remove_file(path)?;
              backups.remove(0);
            } else {
              break;
            }
          }
        }
      },
    }

    Ok(())
  }
}

const CURRENT_FILE_NAME: &str = "CURRENT";
const LOCK_FILE_NAME: &str = "LOCK";
const TEMP_BACKUP_EXTENSION: &str = "tmp";

fn today_backup_file_name() -> String {
  match std::env::var("APP_VERSION") {
    Ok(version_num) => format!("collab_db_{}_{}.zip", version_num, today_zip_timestamp()),
    Err(_) => format!("collab_db_{}.zip", today_zip_timestamp()),
  }
}

/// A unique name such as `collab_db_20261224.zip.4242-1798092172205000000.tmp`. Its extension
/// is not `zip`, so the backup list and the clean-up of old backups never see it.
fn temp_backup_path(zip_file: &Path) -> PathBuf {
  let nanos = std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_nanos())
    .unwrap_or_default();
  let mut name = zip_file.file_name().unwrap_or_default().to_os_string();
  name.push(format!(
    ".{}-{}.{}",
    std::process::id(),
    nanos,
    TEMP_BACKUP_EXTENSION
  ));
  zip_file.with_file_name(name)
}

/// Removes temporary backup files left by a backup that was interrupted, for example when the
/// app was closed during it. Files younger than a day are kept, as a backup may still be
/// writing them.
fn remove_stale_temp_backups(history_folder: &Path) {
  let Ok(entries) = fs::read_dir(history_folder) else {
    return;
  };
  let day = std::time::Duration::from_secs(24 * 60 * 60);
  for entry in entries.flatten() {
    let path = entry.path();
    let is_temp_backup = path.extension().and_then(|s| s.to_str()) == Some(TEMP_BACKUP_EXTENSION)
      && path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|name| name.starts_with("collab_db_"));
    let is_stale = entry
      .metadata()
      .and_then(|m| m.modified())
      .ok()
      .and_then(|modified| modified.elapsed().ok())
      .is_some_and(|age| age > day);
    if path.is_file() && is_temp_backup && is_stale {
      info!("Remove unfinished backup file: {:?}", path);
      let _ = fs::remove_file(&path);
    }
  }
}

/// Reads the name of the MANIFEST file from the contents of a RocksDB CURRENT file.
fn manifest_name_from_current(current: &[u8]) -> io::Result<String> {
  let name = std::str::from_utf8(current)
    .ok()
    .map(|s| s.trim_end_matches(['\r', '\n']))
    .filter(|name| {
      name.starts_with("MANIFEST-")
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_whitespace)
    })
    .ok_or_else(|| {
      io::Error::new(
        io::ErrorKind::InvalidData,
        "CURRENT does not name a MANIFEST file",
      )
    })?;
  Ok(name.to_string())
}

/// True when the ZIP holds a CURRENT file and the MANIFEST it names. A RocksDB copy without
/// them cannot be opened, which is how backups taken by earlier versions on Windows failed.
fn is_restorable_backup(zip_file: &Path) -> bool {
  let check = || -> io::Result<bool> {
    let mut archive = ZipArchive::new(fs::File::open(zip_file)?)?;
    let mut current = Vec::new();
    archive
      .by_name(CURRENT_FILE_NAME)?
      .read_to_end(&mut current)?;
    let manifest = manifest_name_from_current(&current)?;
    let has_manifest = archive.by_name(&manifest).is_ok();
    Ok(has_manifest)
  };
  check().unwrap_or(false)
}

/// Zips the RocksDB folder at `db_path` into `dest` while the database may be open.
///
/// LOCK is left out: it holds no data, and on Windows the open database keeps it locked, so
/// reading it fails. CURRENT and the MANIFEST it names are read before the folder is listed,
/// so every file the copied MANIFEST refers to is already on disk when the rest is copied.
/// Afterwards CURRENT and the MANIFEST must be unchanged. If the database recorded a flush
/// or compaction in the meantime, files may have been added or removed, and an error is
/// returned so that the caller can try again.
fn zip_open_collab_db(db_path: &Path, dest: &Path) -> io::Result<()> {
  let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
  let mut zip = ZipWriter::new(fs::File::create(dest)?);

  let current = fs::read(db_path.join(CURRENT_FILE_NAME))?;
  let manifest_name = manifest_name_from_current(&current)?;
  zip.start_file(CURRENT_FILE_NAME, options)?;
  zip.write_all(&current)?;
  zip.start_file(manifest_name.as_str(), options)?;
  let manifest_len = io::copy(&mut fs::File::open(db_path.join(&manifest_name))?, &mut zip)?;

  let mut names = Vec::new();
  for entry in fs::read_dir(db_path)? {
    let entry = entry?;
    if !entry.file_type()?.is_file() {
      continue;
    }
    let name = entry.file_name().into_string().map_err(|name| {
      io::Error::new(
        io::ErrorKind::InvalidData,
        format!("Invalid file name {:?}", name),
      )
    })?;
    if name != LOCK_FILE_NAME && name != CURRENT_FILE_NAME && name != manifest_name {
      names.push(name);
    }
  }
  names.sort();
  for name in names {
    let mut file = fs::File::open(db_path.join(&name))?;
    zip.start_file(name.as_str(), options)?;
    io::copy(&mut file, &mut zip)?;
  }
  zip.finish()?.sync_all()?;

  let unchanged = fs::read(db_path.join(CURRENT_FILE_NAME))? == current
    && fs::metadata(db_path.join(&manifest_name))?.len() == manifest_len;
  if !unchanged {
    return Err(io::Error::new(
      io::ErrorKind::Other,
      "the database changed its files during the backup",
    ));
  }
  Ok(())
}

fn today_zip_timestamp() -> String {
  Local::now().format(zip_time_format()).to_string()
}

fn zip_time_format() -> &'static str {
  "%Y%m%d"
}

pub(crate) fn validate_collab_db(
  result: Result<Arc<CollabKVDB>, PersistenceError>,
  uid: i64,
  workspace_id: &str,
) -> bool {
  // Attempt to open the collaboration database using the workspace_id. The workspace_id must already
  // exist in the collab database. If it does not, it may be indicative of corruption in the collab database
  // due to other factors.
  info!(
    "open collab db to validate data integration for user {}",
    uid,
  );

  match result {
    Ok(db) => {
      let read_txn = db.read_txn();
      read_txn.is_exist(uid, workspace_id, workspace_id)
    },
    Err(err) => {
      error!("open collab db error when validate collab, {:?}", err);
      !matches!(
        err,
        PersistenceError::RocksdbCorruption(_) | PersistenceError::RocksdbRepairFail(_)
      )
    },
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use collab_plugins::local_storage::kv::KVStore;

  const RECORDS: usize = 30_000;

  fn key(i: usize) -> Vec<u8> {
    format!("backup-test-key-{i:05}").into_bytes()
  }

  fn value(i: usize) -> Vec<u8> {
    format!("backup-test-value-{i:05}-{}", "x".repeat(200)).into_bytes()
  }

  /// Opens a database and writes enough records to fill several write buffers, so it has
  /// table files on disk as well as records that so far live only in the write-ahead log.
  fn open_db_with_records(db_path: &Path) -> CollabKVDB {
    let db = CollabKVDB::open(db_path).unwrap();
    for chunk in (0..RECORDS).collect::<Vec<_>>().chunks(1_000) {
      db.with_write_txn(|txn| {
        for &i in chunk {
          txn.insert(key(i), value(i))?;
        }
        Ok(())
      })
      .unwrap();
    }
    db
  }

  /// Unzips `zip_file` into a new folder, opens the copy and reads every record back.
  fn assert_backup_restores_all_records(zip_file: &Path, restored_path: &Path) {
    unzip_and_replace(zip_file, restored_path).unwrap();
    let restored = CollabKVDB::open(restored_path).unwrap();
    let txn = restored.read_txn();
    for i in 0..RECORDS {
      let stored = txn
        .get(key(i))
        .unwrap()
        .unwrap_or_else(|| panic!("record {} is missing from the restored backup", i));
      let stored: &[u8] = stored.as_ref();
      assert_eq!(stored, value(i).as_slice(), "record {i} differs");
    }
  }

  fn history_files(history_folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(history_folder)
      .unwrap()
      .map(|entry| entry.unwrap().file_name().into_string().unwrap())
      .collect();
    names.sort();
    names
  }

  /// A ZIP like the ones earlier versions left on Windows: it stops at LOCK, so the
  /// MANIFEST named by CURRENT is missing.
  fn write_incomplete_backup(zip_file: &Path) {
    let mut zip = ZipWriter::new(fs::File::create(zip_file).unwrap());
    let options = SimpleFileOptions::default();
    zip.start_file("000004.log", options).unwrap();
    zip.write_all(b"log").unwrap();
    zip.start_file("CURRENT", options).unwrap();
    zip.write_all(b"MANIFEST-000012\n").unwrap();
    zip.start_file("IDENTITY", options).unwrap();
    zip.write_all(b"identity").unwrap();
    zip.start_file("LOCK", options).unwrap();
    zip.finish().unwrap();
  }

  /// Backs up a database that is open and holds its lock file, restores the ZIP into a
  /// new folder, and reads every record back from the restored copy.
  #[test]
  fn backup_of_open_collab_db_restores_all_data() {
    let root = tempfile::tempdir().unwrap();
    let db_path = root.path().join("collab_db");
    let history_folder = root.path().join("collab_db_history");
    fs::create_dir_all(&history_folder).unwrap();

    // The database stays open (and keeps its LOCK file) for the whole backup.
    let db = open_db_with_records(&db_path);
    let backup = CollabDBZipBackup::new(db_path.clone(), history_folder.clone());
    backup.backup().unwrap();
    drop(db);

    assert_eq!(
      history_files(&history_folder),
      vec![today_backup_file_name()]
    );
    assert_backup_restores_all_records(
      &history_folder.join(today_backup_file_name()),
      &root.path().join("restored_collab_db"),
    );
  }

  /// Today's ZIP from an earlier version that cannot be restored is replaced by a new
  /// backup. Backups from earlier days are left alone.
  #[test]
  fn incomplete_backup_from_today_is_replaced() {
    let root = tempfile::tempdir().unwrap();
    let db_path = root.path().join("collab_db");
    let history_folder = root.path().join("collab_db_history");
    fs::create_dir_all(&history_folder).unwrap();
    let today_zip = history_folder.join(today_backup_file_name());
    let older_zip = history_folder.join("collab_db_20200101.zip");
    write_incomplete_backup(&today_zip);
    write_incomplete_backup(&older_zip);
    let older_bytes = fs::read(&older_zip).unwrap();
    assert!(!is_restorable_backup(&today_zip));

    let db = open_db_with_records(&db_path);
    let backup = CollabDBZipBackup::new(db_path.clone(), history_folder.clone());
    backup.backup().unwrap();
    drop(db);

    let mut expected = vec![
      "collab_db_20200101.zip".to_string(),
      today_backup_file_name(),
    ];
    expected.sort();
    assert_eq!(history_files(&history_folder), expected);
    assert_eq!(fs::read(&older_zip).unwrap(), older_bytes);
    assert!(is_restorable_backup(&today_zip));
    assert_backup_restores_all_records(&today_zip, &root.path().join("restored_collab_db"));
  }

  /// A backup that fails leaves the history folder as it was: no new file, and an
  /// existing ZIP for today is not touched.
  #[test]
  fn failed_backup_leaves_no_backup_file() {
    let root = tempfile::tempdir().unwrap();
    let db_path = root.path().join("collab_db");
    let history_folder = root.path().join("collab_db_history");
    fs::create_dir_all(&history_folder).unwrap();
    // A folder with data files but no CURRENT file cannot be backed up.
    fs::create_dir_all(&db_path).unwrap();
    fs::write(db_path.join("000004.log"), b"log").unwrap();

    let backup = CollabDBZipBackup::new(db_path.clone(), history_folder.clone());
    assert!(backup.backup().is_err());
    assert!(history_files(&history_folder).is_empty());

    let today_zip = history_folder.join(today_backup_file_name());
    write_incomplete_backup(&today_zip);
    let today_bytes = fs::read(&today_zip).unwrap();
    assert!(backup.backup().is_err());
    assert_eq!(
      history_files(&history_folder),
      vec![today_backup_file_name()]
    );
    assert_eq!(fs::read(&today_zip).unwrap(), today_bytes);
  }

  #[test]
  fn temp_backup_files_are_ignored_by_listing_and_clean_up() {
    let root = tempfile::tempdir().unwrap();
    let history_folder = root.path().to_path_buf();
    for day in 1..=12 {
      fs::write(
        history_folder.join(format!("collab_db_202001{day:02}.zip")),
        b"zip",
      )
      .unwrap();
    }
    let temp = temp_backup_path(&history_folder.join(today_backup_file_name()));
    assert_ne!(temp.extension().and_then(|s| s.to_str()), Some("zip"));
    fs::write(&temp, b"partial").unwrap();

    let backup = CollabDBZipBackup::new(root.path().join("collab_db"), history_folder.clone());
    backup.clean_old_backups().unwrap();

    let names = history_files(&history_folder);
    assert_eq!(names.len(), 11, "{names:?}");
    assert!(!names.contains(&"collab_db_20200101.zip".to_string()));
    assert!(!names.contains(&"collab_db_20200102.zip".to_string()));
    assert!(temp.exists());
    #[cfg(debug_assertions)]
    assert_eq!(backup.get_backup_list().unwrap().len(), 10);
  }

  #[test]
  fn manifest_name_is_read_from_current() {
    assert_eq!(
      manifest_name_from_current(b"MANIFEST-000038\n").unwrap(),
      "MANIFEST-000038"
    );
    assert!(manifest_name_from_current(b"").is_err());
    assert!(manifest_name_from_current(b"../MANIFEST-000038\n").is_err());
    assert!(manifest_name_from_current(b"OPTIONS-000040\n").is_err());
  }
}
