//! El avance de un trabajo largo, contado en los archivos que va dejando: cuántos hay, a qué ritmo salen y
//! si ya está el resultado. Lo usan la ventana y, más adelante, el móvil.
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// El archivo final cuenta como listo cuando lleva este rato sin cambiar: antes, aún se está escribiendo.
const SETTLED: Duration = Duration::from_secs(8);
const SAMPLE: usize = 20;

pub struct Job {
    pub dir: PathBuf,
    pub ext: String,
    pub total: usize,
    pub result: Option<PathBuf>,
    /// Cuándo se puso la barra: un resultado anterior es de otro intento.
    pub since: SystemTime,
}

pub fn since_ms(ms: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_millis(ms)
}

/// `estado`: «marcha», «parado» (hace mucho que no sale nada), «uniendo» (falta el archivo final) o «listo».
pub fn measure(job: &Job, now: SystemTime) -> Value {
    let mut files: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(&job.dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| (e.metadata().ok(), e.path()))
        .filter(|(_, p)| p.extension().is_some_and(|x| x.eq_ignore_ascii_case(&job.ext)))
        .filter_map(|(m, p)| Some((m?.modified().ok()?, p)))
        .collect();
    files.sort();
    let count = files.len().min(job.total);
    let age = |t: SystemTime| now.duration_since(t).unwrap_or_default();
    let recent = &files[files.len().saturating_sub(SAMPLE + 1)..];
    let pace = match (recent.first(), recent.last()) {
        (Some(a), Some(b)) if recent.len() > 2 => Some(b.0.duration_since(a.0).unwrap_or_default().as_secs_f64() / (recent.len() - 1) as f64),
        _ => None,
    };
    let quiet = age(files.last().map_or(job.since, |f| f.0).max(job.since)).as_secs();
    let result_ready = job.result.as_ref().is_some_and(|r| {
        std::fs::metadata(r).ok().filter(|m| m.is_file() && m.len() > 0).and_then(|m| m.modified().ok()).is_some_and(|t| t >= job.since && age(t) >= SETTLED)
    });
    let full = count >= job.total;
    // Con algo de margen: un fotograma difícil puede tardar varias veces lo normal.
    let stuck = quiet > pace.map_or(600, |p| (p * 10.0) as u64).max(180);
    let state = match (full, &job.result) {
        (_, Some(_)) if result_ready => "listo",
        (true, None) => "listo",
        _ if stuck => "parado",
        (true, Some(_)) => "uniendo",
        _ => "marcha",
    };
    // El último puede estar a medio escribir: se enseña el anterior.
    let last = files.iter().rev().nth(usize::from(state != "listo")).map(|f| f.1.display().to_string());
    json!({
        "hechos": count,
        "total": job.total,
        "estado": state,
        "faltan": pace.filter(|_| state == "marcha").map(|p| (p * (job.total - count) as f64).round() as u64),
        "quieto": quiet,
        "ultimo": last,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(name: &str, frames: usize, total: usize, result: bool) -> Job {
        let dir = std::env::temp_dir().join(format!("excubia-avance-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let t0 = since_ms(1_700_000_000_000);
        for n in 0..frames {
            let f = std::fs::File::create(dir.join(format!("f_{n:04}.png"))).unwrap();
            f.set_modified(t0 + Duration::from_secs(10 * n as u64)).unwrap();
        }
        std::fs::write(dir.join("nota.txt"), "x").unwrap();
        Job { result: result.then(|| dir.join("v.mp4")), dir, ext: "png".into(), total, since: t0 }
    }

    fn at(s: u64) -> SystemTime {
        since_ms(1_700_000_000_000) + Duration::from_secs(s)
    }

    #[test]
    fn it_counts_the_files_and_says_what_is_left() {
        let j = job("cuenta", 30, 100, true);
        let m = measure(&j, at(295));
        assert_eq!((&m["hechos"], &m["estado"], &m["faltan"]), (&json!(30), &json!("marcha"), &json!(700)));
        assert!(m["ultimo"].as_str().unwrap().ends_with("f_0028.png"));
        let _ = std::fs::remove_dir_all(&j.dir);
    }

    #[test]
    fn a_job_that_stopped_says_so() {
        let j = job("parado", 30, 100, true);
        let m = measure(&j, at(290 + 181));
        assert_eq!((&m["estado"], &m["faltan"]), (&json!("parado"), &Value::Null));
        let _ = std::fs::remove_dir_all(&j.dir);
    }

    #[test]
    fn it_is_ready_only_when_the_final_file_is_finished() {
        let j = job("final", 5, 5, true);
        let video = j.result.clone().unwrap();
        assert_eq!(measure(&j, at(45))["estado"], "uniendo");
        let f = std::fs::File::create(&video).unwrap();
        std::io::Write::write_all(&mut &f, b"x").unwrap();
        f.set_modified(at(50)).unwrap();
        assert_eq!(measure(&j, at(52))["estado"], "uniendo");
        assert_eq!(measure(&j, at(60))["estado"], "listo");
        // Uno de un intento anterior no vale.
        f.set_modified(since_ms(1_600_000_000_000)).unwrap();
        assert_eq!(measure(&j, at(60))["estado"], "uniendo");
        let _ = std::fs::remove_dir_all(&j.dir);
    }

    #[test]
    fn without_a_final_file_it_ends_at_the_total() {
        let j = job("total", 5, 5, false);
        assert_eq!(measure(&j, at(41))["estado"], "listo");
        let _ = std::fs::remove_dir_all(&j.dir);
    }
}
