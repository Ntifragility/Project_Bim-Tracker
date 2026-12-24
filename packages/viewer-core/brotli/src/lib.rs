//! A fresh instance per fragment. JS fills the input once and pulls bounded blocks.
use brotli_decompressor::Decompressor;
use std::cell::RefCell;
use std::io::{Cursor, Read};

#[derive(Default)]
struct Decoder {
    input: Vec<u8>,
    stream: Option<Decompressor<Cursor<Vec<u8>>>>,
    output: Vec<u8>,
}

thread_local! {
    static DECODER: RefCell<Decoder> = RefCell::default();
}

#[no_mangle]
pub extern "C" fn prepare(size: usize) -> *mut u8 {
    DECODER.with_borrow_mut(|d| {
        if size == 0 || size > 257 << 20 || !d.input.is_empty() || d.stream.is_some() {
            return std::ptr::null_mut();
        }
        d.input.resize(size, 0);
        d.output.resize(65536, 0);
        d.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    DECODER.with_borrow(|d| d.output.as_ptr())
}

#[no_mangle]
pub extern "C" fn pull() -> i32 {
    DECODER.with_borrow_mut(|d| {
        if d.stream.is_none() {
            let bytes = std::mem::take(&mut d.input);
            d.stream = Some(Decompressor::new(Cursor::new(bytes), 65536));
        }
        match d.stream.as_mut().unwrap().read(&mut d.output) {
            Ok(n) => n as i32,
            Err(_) => -1,
        }
    })
}

// Retain the BSD-3-Clause notice in deployed copies as well as the source tree.
#[used]
#[link_section = "third_party"]
static NOTICE: [u8; include_bytes!("../THIRD_PARTY.txt").len()] =
    *include_bytes!("../THIRD_PARTY.txt");
