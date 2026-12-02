// В релизе на Windows не открываем лишнее консольное окно
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    melo_lib::run()
}
