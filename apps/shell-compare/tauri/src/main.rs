// S-449: the smallest Tauri shell that opens AgEnD's dashboard signed in, to compare its size, memory and start with
// Electron. A measuring tool, not a product: it does not prove who answers on the port (see the comparison's notes).
// The web token and the sign-in code stay in this process: never an argument, never printed.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{WebviewUrl, WebviewWindowBuilder};

type Failure = Box<dyn std::error::Error>;

fn needed(name: &str) -> Result<String, Failure> {
    std::env::var(name).map_err(|_| format!("{name} is not set").into())
}

/// A one-time code from the fleet, asked for with the token from its own folder. HTTP/1.0: the answer ends with the connection.
fn sign_in_code(home: &PathBuf, port: u16) -> Result<String, Failure> {
    let token = std::fs::read_to_string(home.join("web.token"))?;
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    write!(
        stream,
        "POST /auth/issue-code HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nX-Agend-Token: {}\r\nContent-Length: 0\r\n\r\n",
        token.trim()
    )?;
    let mut answer = String::new();
    stream.take(16 * 1024).read_to_string(&mut answer)?;
    let (head, body) = answer.split_once("\r\n\r\n").ok_or("the fleet's answer is incomplete")?;
    if head.split(' ').nth(1) != Some("200") {
        return Err("the fleet refused a sign-in code".into());
    }
    let value: serde_json::Value = serde_json::from_str(body)?;
    Ok(value["code"].as_str().ok_or("the fleet's answer has no code")?.to_owned())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let home = PathBuf::from(needed("AGEND_HOME")?);
            let port: u16 = needed("COMPARE_PORT")?.parse()?;
            let report = PathBuf::from(needed("COMPARE_REPORT")?);
            let profile = PathBuf::from(needed("COMPARE_PROFILE")?);
            let origin: tauri::Url = format!("http://127.0.0.1:{port}").parse()?;
            // With "no", the session saved in the profile must do: a lost one shows the sign-in page, and the start never counts as ready.
            let page = if std::env::var("COMPARE_SIGNIN").as_deref() == Ok("no") {
                origin.join("/ui")?
            } else {
                let mut signin = origin.join("/signin")?;
                signin.set_fragment(Some(&format!("code={}", sign_in_code(&home, port)?)));
                signin
            };
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(page))
                .title("AgEnD")
                .inner_size(960.0, 620.0)   // fits the test machine's 1024x768 screen: a larger window is cut, by each shell in its own way
                .data_directory(profile)
                .initialization_script(include_str!("../../ready.js"))
                .on_navigation(move |to| to.origin() == origin.origin())
                .on_document_title_changed(move |_window, title| {
                    if title.starts_with("AGEND-READY ") {
                        let _ = std::fs::write(&report, title);
                    }
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the comparison shell could not start");
}
