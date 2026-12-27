//! The Windows Recycle Bin, without any window of Windows. An item the Bin can not take stays
//! where it is: the shell would otherwise delete it for good without asking.

use std::path::Path;

use dogear_claude::session_files::Bin;

pub struct RecycleBin;

impl Bin for RecycleBin {
    fn recycle(&self, path: &Path) -> Result<(), String> {
        // The end-to-end suite never fills the real Bin: a folder of its own stands for it.
        #[cfg(feature = "e2e")]
        return match std::env::var_os("DOGEAR_E2E_BIN") {
            Some(bin) => {
                let name = path.file_name().unwrap_or_default();
                std::fs::rename(path, Path::new(&bin).join(name)).map_err(|e| e.to_string())
            }
            None => Err("this test build has no Recycle Bin".into()),
        };
        #[cfg_attr(feature = "e2e", allow(unreachable_code))]
        let path = path.to_path_buf();
        // A thread of its own: the shell wants a single-threaded apartment.
        std::thread::spawn(move || shell::recycle(&path))
            .join()
            .unwrap_or_else(|_| Err("the Recycle Bin could not be used".into()))
    }
}

mod shell {
    use std::cell::Cell;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::rc::Rc;

    use windows::core::{implement, Error, Ref, Result, HRESULT, PCWSTR};
    use windows::Win32::Foundation::{E_ABORT, E_NOTIMPL};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl,
        IShellItem, SHCreateItemFromParsingName, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE,
        FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
        TSF_DELETE_RECYCLE_IF_POSSIBLE,
    };

    const NO_BIN: &str =
        "the Recycle Bin is not available for it (a drive without one, or too big)";

    /// Stops a deletion that would be for good.
    #[implement(IFileOperationProgressSink)]
    struct OnlyRecycle {
        refused: Rc<Cell<bool>>,
    }

    impl IFileOperationProgressSink_Impl for OnlyRecycle_Impl {
        fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> Result<()> {
            if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
                self.refused.set(true);
                return Err(Error::from(E_ABORT));
            }
            Ok(())
        }
        fn StartOperations(&self) -> Result<()> {
            Ok(())
        }
        fn FinishOperations(&self, _: HRESULT) -> Result<()> {
            Ok(())
        }
        fn PostDeleteItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn PostRenameItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn PreMoveItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn PostMoveItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn PreCopyItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn PostCopyItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn PostNewItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: &PCWSTR,
            _: u32,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }
        fn UpdateProgress(&self, _: u32, _: u32) -> Result<()> {
            Ok(())
        }
        fn ResetTimer(&self) -> Result<()> {
            Ok(())
        }
        fn PauseTimer(&self) -> Result<()> {
            Ok(())
        }
        fn ResumeTimer(&self) -> Result<()> {
            Ok(())
        }
    }

    pub fn recycle(path: &Path) -> std::result::Result<(), String> {
        // SAFETY: the first use of COM on this thread, undone below.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
            .ok()
            .map_err(|e| e.message())?;
        let refused = Rc::new(Cell::new(false));
        let done = delete(path, refused.clone());
        // SAFETY: every COM object of `delete` is released by now.
        unsafe { CoUninitialize() };
        if refused.get() {
            return Err(NO_BIN.into());
        }
        done.map_err(|e| e.message())?;
        match path.symlink_metadata() {
            Ok(_) => Err("it could not be moved; something may still have it open".into()),
            Err(_) => Ok(()),
        }
    }

    fn delete(path: &Path, refused: Rc<Cell<bool>>) -> Result<()> {
        // The shell takes no `/`.
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .map(|c| {
                if c == u16::from(b'/') {
                    u16::from(b'\\')
                } else {
                    c
                }
            })
            .chain([0])
            .collect();
        // SAFETY: COM calls on objects of this thread; `wide` ends in a zero and outlives them.
        unsafe {
            let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)?;
            operation.SetOperationFlags(
                FOF_ALLOWUNDO
                    | FOF_SILENT
                    | FOF_NOCONFIRMATION
                    | FOF_NOERRORUI
                    | FOFX_RECYCLEONDELETE
                    | FOFX_EARLYFAILURE,
            )?;
            let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None)?;
            let sink: IFileOperationProgressSink = OnlyRecycle { refused }.into();
            operation.DeleteItem(&item, &sink)?;
            operation.PerformOperations()?;
            if operation.GetAnyOperationsAborted()?.as_bool() {
                return Err(Error::from(E_ABORT));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Uses the real Recycle Bin and leaves the items there; run by hand with `--ignored`.
    #[test]
    #[ignore = "puts small files into the real Recycle Bin"]
    fn files_and_folders_go_to_the_real_bin() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("dogear-recycle-test.txt");
        let folder = dir.path().join("dogear-recycle-test");
        std::fs::write(&file, "test").unwrap();
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("inside.txt"), "test").unwrap();
        for path in [&file, &folder] {
            RecycleBin.recycle(path).unwrap();
            assert!(!path.exists());
        }
        assert!(RecycleBin.recycle(&file).is_err());
    }
}
