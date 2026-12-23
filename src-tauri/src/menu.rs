use crate::commands::open_external_url_checked;
use tauri::menu::{Menu, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

struct Labels {
    about: &'static str,
    preferences: &'static str,
    check_for_update: &'static str,
    hide_mqttx: &'static str,
    hide_others: &'static str,
    show_all: &'static str,
    quit: &'static str,
    file: &'static str,
    new_window: &'static str,
    close_window: &'static str,
    edit: &'static str,
    undo: &'static str,
    redo: &'static str,
    cut: &'static str,
    copy: &'static str,
    paste: &'static str,
    select_all: &'static str,
    new_connections: &'static str,
    send_payload: &'static str,
    search: &'static str,
    view: &'static str,
    reload: &'static str,
    toggle_full_screen: &'static str,
    window: &'static str,
    minimize: &'static str,
    zoom: &'static str,
    help: &'static str,
    learn_more_mqttx: &'static str,
    learn_more_emqx: &'static str,
    report_problem: &'static str,
    mqttx_website: &'static str,
    emqx_website: &'static str,
}

fn labels_for_lang(lang: &str) -> Labels {
    match lang {
        "zh" => Labels {
            about: "关于 MQTTX",
            preferences: "偏好设置",
            check_for_update: "检查更新",
            hide_mqttx: "隐藏 MQTTX",
            hide_others: "隐藏其他",
            show_all: "显示全部",
            quit: "退出 MQTTX",
            file: "文件",
            new_window: "新建窗口",
            close_window: "关闭窗口",
            edit: "编辑",
            undo: "撤销",
            redo: "重做",
            cut: "剪切",
            copy: "复制",
            paste: "粘贴",
            select_all: "全选",
            new_connections: "新建连接",
            send_payload: "发送负载",
            search: "搜索",
            view: "显示",
            reload: "重新加载",
            toggle_full_screen: "切换全屏",
            window: "窗口",
            minimize: "最小化",
            zoom: "缩放",
            help: "帮助",
            learn_more_mqttx: "了解更多 MQTTX",
            learn_more_emqx: "了解更多 EMQX",
            report_problem: "报告问题",
            mqttx_website: "MQTTX 官网",
            emqx_website: "EMQX 官网",
        },
        "ja" => Labels {
            about: "MQTTX について",
            preferences: "設定",
            check_for_update: "更新を確認",
            hide_mqttx: "MQTTX を隠す",
            hide_others: "他を隠す",
            show_all: "すべて表示",
            quit: "MQTTX を終了",
            file: "ファイル",
            new_window: "新しいウィンドウ",
            close_window: "ウィンドウを閉じる",
            edit: "編集",
            undo: "元に戻す",
            redo: "やり直す",
            cut: "切り取り",
            copy: "コピー",
            paste: "貼り付け",
            select_all: "すべて選択",
            new_connections: "新しい接続",
            send_payload: "ペイロードを送信",
            search: "検索",
            view: "表示",
            reload: "再読み込み",
            toggle_full_screen: "全画面表示を切り替え",
            window: "ウィンドウ",
            minimize: "最小化",
            zoom: "ズーム",
            help: "ヘルプ",
            learn_more_mqttx: "MQTTX についてもっと知る",
            learn_more_emqx: "EMQX についてもっと知る",
            report_problem: "問題を報告",
            mqttx_website: "MQTTX ウェブサイト",
            emqx_website: "EMQX ウェブサイト",
        },
        "tr" => Labels {
            about: "MQTTX Hakkında",
            preferences: "Tercihler",
            check_for_update: "Güncellemeleri kontrol et",
            hide_mqttx: "MQTTX Gizle",
            hide_others: "Diğerlerini Gizle",
            show_all: "Tümünü Göster",
            quit: "MQTTX'i Kapat",
            file: "Dosya",
            new_window: "Yeni pencere",
            close_window: "Pencereyi Kapat",
            edit: "Düzenle",
            undo: "Geri Al",
            redo: "Yinele",
            cut: "Kes",
            copy: "Kopyala",
            paste: "Yapıştır",
            select_all: "Tümünü Seç",
            new_connections: "Yeni bağlantı",
            send_payload: "Yük Gönder",
            search: "Ara",
            view: "Görünüm",
            reload: "Yeniden Yükle",
            toggle_full_screen: "Tam Ekranı Aç/Kapat",
            window: "Pencere",
            minimize: "Küçült",
            zoom: "Yakınlaştır",
            help: "Yardım",
            learn_more_mqttx: "MQTTX Hakkında Daha Fazla Bilgi Edinin",
            learn_more_emqx: "EMQX Hakkında Daha Fazla Bilgi Edinin",
            report_problem: "Sorunu Bildir",
            mqttx_website: "MQTTX Web Sitesi",
            emqx_website: "EMQX Web Sitesi",
        },
        "hu" => Labels {
            about: "A MQTTX-ről",
            preferences: "Beállítások",
            check_for_update: "Frissítések keresése",
            hide_mqttx: "MQTTX elrejtése",
            hide_others: "Mások elrejtése",
            show_all: "Mindent mutat",
            quit: "MQTTX kilépése",
            file: "Fájl",
            new_window: "Új ablak",
            close_window: "Ablak bezárása",
            edit: "Szerkesztés",
            undo: "Visszavonás",
            redo: "Újra",
            cut: "Kivágás",
            copy: "Másolás",
            paste: "Beillesztés",
            select_all: "Összes kijelölése",
            new_connections: "Új kapcsolat",
            send_payload: "Küldés",
            search: "Keresés",
            view: "Nézet",
            reload: "Újratöltés",
            toggle_full_screen: "Teljes képernyő megjelenítése/elrejtése",
            window: "Ablak",
            minimize: "Kis méret",
            zoom: "Nagyítás",
            help: "Súgó",
            learn_more_mqttx: "Tudjon meg többet az MQTTX-ről",
            learn_more_emqx: "Tudjon meg többet az EMQX-ről",
            report_problem: "Probléma jelentése",
            mqttx_website: "MQTTX weboldal",
            emqx_website: "EMQX weboldal",
        },
        "ko" => Labels {
            about: "MQTTX 정보",
            preferences: "환경설정",
            check_for_update: "업데이트 확인",
            hide_mqttx: "MQTTX 가리기",
            hide_others: "기타 가리기",
            show_all: "모두 보기",
            quit: "MQTTX 종료",
            file: "파일",
            new_window: "새 창",
            close_window: "창 닫기",
            edit: "편집",
            undo: "실행 취소",
            redo: "다시 실행",
            cut: "잘라내기",
            copy: "복사",
            paste: "붙여넣기",
            select_all: "모두 선택",
            new_connections: "새 연결",
            send_payload: "페이로드 전송",
            search: "검색",
            view: "보기",
            reload: "새로 고침",
            toggle_full_screen: "전체 화면 전환",
            window: "창",
            minimize: "최소화",
            zoom: "확대/축소",
            help: "도움말",
            learn_more_mqttx: "MQTTX에 대해 자세히 알아보기",
            learn_more_emqx: "EMQX에 대해 자세히 알아보기",
            report_problem: "문제 보고",
            mqttx_website: "MQTTX 웹사이트",
            emqx_website: "EMQX 웹사이트",
        },
        _ => Labels {
            about: "About MQTTX",
            preferences: "Preferences",
            check_for_update: "Check for update",
            hide_mqttx: "Hide MQTTX",
            hide_others: "Hide Others",
            show_all: "Show All",
            quit: "Quit MQTTX",
            file: "File",
            new_window: "New Window",
            close_window: "Close Window",
            edit: "Edit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            new_connections: "New Connection",
            send_payload: "Send Payload",
            search: "Search",
            view: "View",
            reload: "Reload",
            toggle_full_screen: "Toggle Full Screen",
            window: "Window",
            minimize: "Minimize",
            zoom: "Zoom",
            help: "Help",
            learn_more_mqttx: "Learn More About MQTTX",
            learn_more_emqx: "Learn More About EMQX",
            report_problem: "Report Problem",
            mqttx_website: "MQTTX Website",
            emqx_website: "EMQX Website",
        },
    }
}

pub fn build_menu(app: &AppHandle, lang: &str) -> tauri::Result<Menu<Wry>> {
    let labels = labels_for_lang(lang);
    let menu = Menu::new(app)?;

    #[cfg(target_os = "macos")]
    {
        let about = MenuItemBuilder::with_id("menu:about", labels.about)
            .accelerator("CmdOrCtrl+B")
            .build(app)?;
        let preferences = MenuItemBuilder::with_id("menu:preferences", labels.preferences)
            .accelerator("CmdOrCtrl+,")
            .build(app)?;
        let check_update = MenuItemBuilder::with_id("menu:clickUpdate", labels.check_for_update)
            .build(app)?;
        let app_submenu = SubmenuBuilder::new(app, "MQTTX")
            .item(&about)
            .separator()
            .item(&preferences)
            .item(&check_update)
            .separator()
            .item(&PredefinedMenuItem::hide(app, Some(labels.hide_mqttx))?)
            .item(&PredefinedMenuItem::hide_others(app, Some(labels.hide_others))?)
            .item(&PredefinedMenuItem::show_all(app, Some(labels.show_all))?)
            .separator()
            .item(&PredefinedMenuItem::quit(app, Some(labels.quit))?)
            .build()?;
        menu.append(&app_submenu)?;
    }

    let new_window = MenuItemBuilder::with_id("menu:newWindow", labels.new_window)
        .accelerator("CmdOrCtrl+Shift+N")
        .build(app)?;
    let close_window = MenuItemBuilder::with_id("close_window", labels.close_window)
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let file_submenu = SubmenuBuilder::new(app, labels.file)
        .item(&new_window)
        .item(&close_window)
        .build()?;
    menu.append(&file_submenu)?;

    let new_connections = MenuItemBuilder::with_id("menu:newConnections", labels.new_connections)
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let send_payload = MenuItemBuilder::with_id("menu:sendPayload", labels.send_payload)
        .accelerator("CmdOrCtrl+Enter")
        .build(app)?;
    let search = MenuItemBuilder::with_id("menu:searchContent", labels.search)
        .accelerator("CmdOrCtrl+F")
        .build(app)?;

    let edit_submenu = SubmenuBuilder::new(app, labels.edit)
        .item(&PredefinedMenuItem::undo(app, Some(labels.undo))?)
        .item(&PredefinedMenuItem::redo(app, Some(labels.redo))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(labels.cut))?)
        .item(&PredefinedMenuItem::copy(app, Some(labels.copy))?)
        .item(&PredefinedMenuItem::paste(app, Some(labels.paste))?)
        .item(&PredefinedMenuItem::select_all(app, Some(labels.select_all))?)
        .separator()
        .item(&new_connections)
        .item(&send_payload)
        .item(&search)
        .build()?;
    menu.append(&edit_submenu)?;

    let reload = MenuItemBuilder::with_id("view:reload", labels.reload)
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let view_submenu = SubmenuBuilder::new(app, labels.view)
        .item(&reload)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some(labels.toggle_full_screen))?)
        .build()?;
    menu.append(&view_submenu)?;

    #[cfg(not(target_os = "macos"))]
    let mut window_builder = SubmenuBuilder::new(app, labels.window)
        .item(&PredefinedMenuItem::minimize(app, Some(labels.minimize))?)
        .item(&PredefinedMenuItem::maximize(app, Some(labels.zoom))?);
    #[cfg(target_os = "macos")]
    let window_builder = SubmenuBuilder::new(app, labels.window)
        .item(&PredefinedMenuItem::minimize(app, Some(labels.minimize))?)
        .item(&PredefinedMenuItem::maximize(app, Some(labels.zoom))?);
    #[cfg(not(target_os = "macos"))]
    {
        let close_window_win =
            MenuItemBuilder::with_id("close_window", labels.close_window).build(app)?;
        window_builder = window_builder.separator().item(&close_window_win);
    }
    menu.append(&window_builder.build()?)?;

    let learn_mqttx =
        MenuItemBuilder::with_id("help:learnMQTTX", labels.learn_more_mqttx).build(app)?;
    let learn_emqx =
        MenuItemBuilder::with_id("help:learnEMQX", labels.learn_more_emqx).build(app)?;
    let report_problem =
        MenuItemBuilder::with_id("help:reportProblem", labels.report_problem).build(app)?;
    let mqttx_website =
        MenuItemBuilder::with_id("help:mqttxWebsite", labels.mqttx_website).build(app)?;
    let emqx_website =
        MenuItemBuilder::with_id("help:emqxWebsite", labels.emqx_website).build(app)?;
    let help_submenu = SubmenuBuilder::new(app, labels.help)
        .item(&learn_mqttx)
        .item(&learn_emqx)
        .item(&report_problem)
        .separator()
        .item(&mqttx_website)
        .item(&emqx_website)
        .build()?;
    menu.append(&help_submenu)?;

    Ok(menu)
}

pub fn rebuild_menu(app: &AppHandle, lang: &str) -> Result<(), String> {
    let menu = build_menu(app, lang).map_err(|err| format!("Failed to build menu: {}", err))?;
    app.set_menu(menu)
        .map_err(|err| format!("Failed to set application menu: {}", err))?;
    Ok(())
}

fn target_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    if let Some(win) = windows.values().find(|w| w.is_focused().unwrap_or(false)) {
        return Some(win.clone());
    }
    app.get_webview_window("main")
}

pub fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "menu:about"
        | "menu:preferences"
        | "menu:clickUpdate"
        | "menu:newWindow"
        | "menu:newConnections"
        | "menu:sendPayload"
        | "menu:searchContent" => {
            if let Some(win) = target_window(app) {
                let _ = win.emit(id, ());
            } else {
                let _ = app.emit(id, ());
            }
        }
        "close_window" => {
            if let Some(win) = target_window(app) {
                // Closing the main window exits the app, so CmdOrCtrl+W closes only secondary windows.
                if win.label() != "main" {
                    let _ = win.close();
                }
            }
        }
        "view:reload" => {
            if let Some(win) = target_window(app) {
                let _ = win.eval("window.location.reload()");
            }
        }
        "help:learnMQTTX" => {
            let _ = open_external_url_checked(app, "https://github.com/emqx/MQTTX");
        }
        "help:learnEMQX" => {
            let _ = open_external_url_checked(app, "https://github.com/emqx/emqx");
        }
        "help:reportProblem" => {
            let _ = open_external_url_checked(app, "https://github.com/emqx/MQTTX/issues");
        }
        "help:mqttxWebsite" => {
            let _ = open_external_url_checked(app, "https://mqttx.app");
        }
        "help:emqxWebsite" => {
            let _ = open_external_url_checked(app, "https://www.emqx.io");
        }
        _ => {}
    }
}
