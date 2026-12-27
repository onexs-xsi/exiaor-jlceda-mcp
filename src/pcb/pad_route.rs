//! Draft routes between two explicitly identified component pads.
mod avoid;
mod chamfer;
mod group;
mod multilayer;
use super::{
    change::{Point, copper},
    workflow::Route,
};
use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    schematic::invalid,
};
pub use group::Group;
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const CENTERS: &str = concat!(
    include_str!("../editor/pcb_guard.js"),
    "\n",
    include_str!("../editor/pcb_source.js"),
    "\n",
    include_str!("../editor/pcb_pad_route.js")
);

#[derive(Clone, PartialEq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Endpoint {
    /// Exact placed component primitive ID.
    component_id: String,
    /// Full native instance pad ID, as returned by pcb.inspect pad_links.
    pad_id: String,
}

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Path {
    /// One straight segment, including a diagonal.
    Direct,
    /// Horizontal first, then vertical. An aligned pair needs one segment.
    X,
    /// Vertical first, then horizontal. An aligned pair needs one segment.
    Y,
    /// A 45-degree track first, then a track along the longer axis. No detour search.
    DiagonalFirst,
    /// A track along the longer axis first, then a 45-degree track into the end pad.
    DiagonalLast,
    /// Bounded orthogonal detour search on one observed signal layer. Requires an explicit foreign-copper gap and a verified single outline.
    Avoid,
    /// Single-layer obstacle search with 45-degree chamfers. The modified route must pass a new, revision-bound preflight.
    #[serde(rename = "avoid_45")]
    Avoid45,
    /// Bounded orthogonal search over explicitly allowed signal layers and through-via dimensions.
    AvoidLayers,
}

impl Path {
    fn searches(self) -> bool {
        matches!(self, Self::Avoid | Self::Avoid45 | Self::AvoidLayers)
    }

    fn search_scope(self) -> &'static str {
        match self {
            Self::Avoid45 => chamfer::SCOPE,
            Self::AvoidLayers => multilayer::SCOPE,
            _ => avoid::SCOPE,
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    /// Exact visible project name.
    project: String,
    /// Exact project UUID.
    project_id: String,
    /// Exact active PCB UUID.
    pcb_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    start_pad: Endpoint,
    end_pad: Endpoint,
    /// Exact existing nonempty net on both pads.
    net: String,
    /// Enabled start signal layer. Also applies to the end pad unless multilayer.end_layer is supplied.
    layer: u32,
    /// Width of each proposed track in mil.
    width_mil: f64,
    path: Path,
    /// Required only for avoid_layers. Select allowed signal layers, the end layer and the through-via geometry and budget.
    multilayer: Option<multilayer::Options>,
    /// Required gap in mil from the track copper edge to a verified straight closed board outline centerline.
    min_outline_gap_mil: Option<f64>,
    /// Minimum edge gap in mil to observed foreign copper. Required for avoid, avoid_45 and avoid_layers. An unverified or insufficient gap prevents route handoff.
    min_foreign_copper_gap_mil: Option<f64>,
}

#[derive(Deserialize, Serialize, PartialEq)]
struct Observation {
    component_id: String,
    pad_id: String,
    number: String,
    at: Point,
}

fn exact(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}

fn read_error(issue: &str) -> Problem {
    match issue {
        "pcb_changed" => editor::CHANGED,
        "no_active_pcb" => Problem {
            code: "no_active_pcb",
            message: "The specified PCB must be active in the selected project.",
        },
        "pad_route_owner" => Problem {
            code: "pad_route_owner",
            message: "A requested placed component did not match its exact native ID.",
        },
        "pad_route_id" => Problem {
            code: "pad_route_id",
            message: "A full native pad ID was missing, repeated, or had another native parent.",
        },
        "pad_route_net" => Problem {
            code: "pad_route_net",
            message: "A selected pad does not report the requested net.",
        },
        "pad_route_layer" => Problem {
            code: "pad_route_layer",
            message: "Both component pads must report the requested signal layer.",
        },
        "pad_route_unavailable" => Problem {
            code: "pad_route_unavailable",
            message: "The editor could not supply both exact pad numbers and finite centers within the bounded inventory.",
        },
        _ => INVALID_REPLY,
    }
}

fn mil_ticks(v: f64) -> Option<i64> {
    let n = (1000. * v).round();
    (v.abs() <= 1e9 && n / 1000. == v).then_some(n as i64)
}

fn diagonal_corner(path: Path, a: Point, b: Point) -> Result<Option<Point>, Problem> {
    let [Some(x), Some(y), Some(u), Some(v)] = [a.x, a.y, b.x, b.y].map(mil_ticks) else {
        // TwoDiff gives the rounded span and its residual. A rounded subtraction
        // alone can hide a small offset and misclassify a line as 45 degrees.
        let span = |p: f64, q: f64| {
            let (high, low) = (p.max(q), p.min(q));
            let d = high - low;
            let t = high - d;
            (d, (high - (d + t)) + (t - low))
        };
        if span(a.x, b.x) == span(a.y, b.y) {
            return Ok(None);
        }
        return Err(invalid(
            "A new 45-degree corner requires pad centers on the 0.001 mil grid within ±1,000,000,000 mil. Use direct, x, y or an explicit pcb.route for these centers; no endpoint was rounded.",
        ));
    };
    let (dx, dy) = (u - x, v - y);
    let n = dx.abs().min(dy.abs());
    if dx.abs() == dy.abs() {
        return Ok(None);
    }
    let (sx, sy) = (n * dx.signum(), n * dy.signum());
    let (cx, cy) = if matches!(path, Path::DiagonalFirst) {
        (x + sx, y + sy)
    } else {
        (u - sx, v - sy)
    };
    Ok(Some(Point {
        x: cx as f64 / 1000.,
        y: cy as f64 / 1000.,
    }))
}

fn points(path: Path, start: Point, end: Point) -> Result<Vec<Point>, Problem> {
    if path.searches() {
        return Err(INVALID_REPLY);
    }
    if !start.finite() || !end.finite() {
        return Err(INVALID_REPLY);
    }
    if start == end {
        return Err(invalid("The two pad centers coincide."));
    }
    let mut path_points = vec![start];
    if start.x != end.x && start.y != end.y {
        match path {
            Path::X => path_points.push(Point {
                x: end.x,
                y: start.y,
            }),
            Path::Y => path_points.push(Point {
                x: start.x,
                y: end.y,
            }),
            Path::DiagonalFirst | Path::DiagonalLast => {
                path_points.extend(diagonal_corner(path, start, end)?)
            }
            Path::Direct | Path::Avoid | Path::Avoid45 | Path::AvoidLayers => {}
        }
    }
    path_points.push(end);
    Ok(path_points)
}

impl Draft {
    fn check(&self) -> Result<(), Problem> {
        if (self.path == Path::AvoidLayers) != self.multilayer.is_some()
            || self
                .multilayer
                .as_ref()
                .is_some_and(|m| !m.valid(self.layer))
        {
            return Err(invalid(
                "For avoid_layers specify two to four distinct allowed signal layers including the start and end, a positive via hole smaller than its diameter, and a maximum of one to four vias. Omit multilayer for other paths.",
            ));
        }
        if self.path.searches() && self.min_foreign_copper_gap_mil.is_none() {
            return Err(invalid(
                "For an obstacle search, explicitly specify min_foreign_copper_gap_mil. The minimum outline gap defaults to zero.",
            ));
        }
        let keys = [
            &self.project,
            &self.project_id,
            &self.pcb_id,
            &self.net,
            &self.start_pad.component_id,
            &self.start_pad.pad_id,
            &self.end_pad.component_id,
            &self.end_pad.pad_id,
        ];
        if !keys.iter().all(|s| exact(s))
            || self.start_pad.pad_id == self.end_pad.pad_id
            || !copper(self.layer)
            || !self.width_mil.is_finite()
            || self.width_mil <= 0.
            || [self.min_outline_gap_mil, self.min_foreign_copper_gap_mil]
                .into_iter()
                .flatten()
                .any(|gap| !gap.is_finite() || gap < 0.)
        {
            return Err(invalid(
                "Specify the exact project, PCB, two distinct full component pad IDs with their owners, named net, signal layer, positive track width and nonnegative optional gaps.",
            ));
        }
        Ok(())
    }

    fn permits_gap_handoff(&self, steps: &[Value]) -> bool {
        let Some(gap) = self.min_foreign_copper_gap_mil else {
            return true;
        };
        !steps.is_empty()
            && steps.iter().all(|step| {
                let observed = &step["route_constraints"]["foreign_copper"];
                observed["state"] == "met" && observed["requested_gap_mil"].as_f64() == Some(gap)
            })
    }

    fn route_args(&self, window_id: &str, points: &[Point]) -> Value {
        let steps: Vec<_> = points
            .iter()
            .skip(1)
            .map(|p| json!({"kind":"track","to":p}))
            .collect();
        self.route_steps(window_id, points[0], &steps)
    }

    fn route_steps(&self, window_id: &str, start: Point, steps: &[Value]) -> Value {
        let mut args = json!({"project":self.project,"project_id":self.project_id,"pcb_id":self.pcb_id,
            "window_id":window_id,"start":start,"start_pad":self.start_pad,"end_pad":self.end_pad,
            "net":self.net,"layer":self.layer,"line_width":self.width_mil,"steps":steps});
        if let Some(gap) = self
            .min_outline_gap_mil
            .or(self.path.searches().then_some(0.))
        {
            args["min_outline_gap_mil"] = json!(gap);
        }
        if let Some(gap) = self.min_foreign_copper_gap_mil {
            args["min_foreign_copper_gap_mil"] = json!(gap);
        }
        args
    }
}

fn observation(raw: &Value, key: &str, expected: &Endpoint) -> Result<Observation, Problem> {
    let seen: Observation = serde_json::from_value(raw[key].clone()).map_err(|_| INVALID_REPLY)?;
    if seen.component_id != expected.component_id
        || seen.pad_id != expected.pad_id
        || seen.number.trim().is_empty()
        || !seen.at.finite()
    {
        return Err(INVALID_REPLY);
    }
    Ok(seen)
}

fn corroborated(r: &Value, p: &Observation) -> Result<bool, Problem> {
    if r["state"] != "met" {
        return Ok(false);
    }
    let local = r["source_local_id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(INVALID_REPLY)?;
    if r["pad_id"] != p.pad_id
        || r["component_id"] != p.component_id
        || p.pad_id.strip_prefix(p.component_id.as_str()) != Some(local)
    {
        return Err(INVALID_REPLY);
    }
    if r["pad_number"] != p.number {
        return Err(editor::CHANGED);
    }
    Ok(true)
}

impl Action for Draft {
    async fn run(self) -> Outcome {
        self.check()?;
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let searching = self.path.searches();
        let (info, raw) = editor::query(
            &target,
            if searching { avoid::SCRIPT } else { CENTERS },
            json!({"pcb_id":self.pcb_id,"net":self.net,"layer":self.layer,
            "width_mil":self.width_mil,"min_outline_gap_mil":self.min_outline_gap_mil.unwrap_or(0.),
            "min_foreign_copper_gap_mil":self.min_foreign_copper_gap_mil,
            "start_pad":self.start_pad,"end_pad":self.end_pad,"multilayer":self.multilayer}),
        )
        .await?;
        if let Some(issue) = raw.get("issue") {
            return Err(read_error(issue.as_str().unwrap_or("")));
        }
        if raw["pcb"]["id"] != self.pcb_id || raw["tab"].as_str().is_none_or(str::is_empty) {
            return Err(editor::CHANGED);
        }
        let prior_revision = if searching {
            let rev = crate::edit::document_revision(
                raw["source"].as_str().ok_or(INVALID_REPLY)?,
                &self.pcb_id,
                "PCB",
            )?;
            if self.multilayer.is_some() {
                avoid::validate_method(&raw["planning"], true)?
            } else {
                avoid::validate(&raw["planning"])?
            };
            let observed = raw["planning"]["state"] == "existing_path_observed";
            if observed != raw.get("existing_path").is_some() {
                return Err(INVALID_REPLY);
            }
            if raw["planning"]["state"] != "candidate" {
                if raw.get("points") != Some(&Value::Null)
                    || self.multilayer.is_some() && raw.get("vertices") != Some(&Value::Null)
                {
                    return Err(INVALID_REPLY);
                }
                let mut result = avoid::no_handoff(&self, &info, &raw, &rev);
                if observed {
                    let evidence = avoid::existing(&self, &raw)?;
                    result["endpoints"] =
                        json!({"start_pad":evidence["start_pad"],"end_pad":evidence["end_pad"]});
                    result["existing_path"] = evidence;
                }
                return Ok(result);
            }
            Some(rev)
        } else {
            None
        };
        let start = observation(&raw, "start_pad", &self.start_pad)?;
        let end = observation(&raw, "end_pad", &self.end_pad)?;
        let window_id = info.window_id();
        let (points, mut args) = if let Some(m) = &self.multilayer {
            let (points, steps) = m.path(&raw, self.layer, start.at, end.at)?;
            (points, self.route_steps(&window_id, start.at, &steps))
        } else {
            let points = if self.path == Path::Avoid45 {
                let revision = prior_revision.as_deref().ok_or(INVALID_REPLY)?;
                let Some(candidate) = chamfer::candidate(&raw, start.at, end.at, self.width_mil)
                else {
                    let mut result = avoid::no_handoff(&self, &info, &raw, revision);
                    result["state"] = json!("planning_unverified");
                    result["planning"]["state"] = json!("planning_unverified");
                    result["planning"]["reason"] = json!("chamfer_unavailable");
                    return Ok(result);
                };
                candidate
            } else if searching {
                avoid::points(&raw, start.at, end.at)?
            } else {
                points(self.path, start.at, end.at)?
            };
            let args = self.route_args(&window_id, &points);
            (points, args)
        };
        if self.path == Path::Avoid45 {
            args["expected_revision"] = json!(prior_revision.as_deref().ok_or(INVALID_REPLY)?);
        }
        let route: Route = serde_json::from_value(args.clone()).map_err(|_| INVALID_REPLY)?;
        // Reuse the ordinary route's bound source, per-step clearance observations
        // and next preview. No write or persistence capability is dispatched here.
        let review = route.run().await?;
        if review["pcb"]["id"] != self.pcb_id
            || review["tab"] != raw["tab"]
            || review["editor"]["window_id"] != window_id
            || review["editor"]["project_id"] != self.project_id
            || prior_revision
                .as_deref()
                .is_some_and(|s| review["revision"] != s)
        {
            return Err(editor::CHANGED);
        }
        let steps = review["steps"].as_array().ok_or(INVALID_REPLY)?;
        if steps.len() + 1 != points.len() {
            return Err(INVALID_REPLY);
        }
        let constraints = &steps[0]["route_constraints"];
        let mut anchors_met = true;
        for step in steps {
            let evidence = &step["route_constraints"];
            anchors_met &= corroborated(&evidence["start_pad"], &start)?;
            anchors_met &= corroborated(&evidence["end_pad"], &end)?;
        }
        let mut result = json!({"workflow":"route_pads","editor":review["editor"],"pcb":review["pcb"],
            "tab":review["tab"],"revision":review["revision"],"path":self.path,"net":self.net,"layer":self.layer,
            "width_mil":self.width_mil,"position_unit":"mil","state":"endpoints_unverified","draft":null,
            "route":null,"next":null,"endpoints":{"start_pad":constraints["start_pad"],"end_pad":constraints["end_pad"]},
            "coverage":review["coverage"],"applied":false,"saved":false,"electrical_verified":false,
            "scope":"User-selected same-layer template. Known contact and explicitly requested edge gaps use current modeled copper and envelopes only. No automatic detour, manufacturing rule certification, or connectivity proof."});
        if let Some(m) = &self.multilayer {
            result["multilayer"] = json!(m);
        }
        if searching {
            result["planning"] = raw["planning"].clone();
            result["scope"] = json!(self.path.search_scope());
            if !anchors_met
                || review["state"] != "ready"
                || review["next"]["id"] != "pcb.preview"
                || review["next"]["args"]["expected_revision"] != review["revision"]
                || !self.permits_gap_handoff(steps)
                || steps.iter().any(|step| {
                    step["status"] != "pending"
                        || step["route_constraints"]["met"] != true
                        || step["route_constraints"]["outline"]["state"] != "met"
                })
            {
                result["state"] = json!("planning_unverified");
                result["planning"]["state"] = json!("planning_unverified");
                result["planning"]["reason"] = json!("final_route_preflight_not_ready");
                if self.multilayer.is_some() {
                    result["planning"]["vias_used"] = Value::Null;
                }
                return Ok(result);
            }
            result["planning"]["state"] = json!("ready");
        }
        if anchors_met {
            result["state"] = review["state"].clone();
            result["draft"] = json!({"points":points,"steps":review["steps"]});
            if self.path == Path::Avoid45 {
                result["draft"]["orthogonal_points"] = raw["points"].clone();
            }
            if self.multilayer.is_some() {
                result["draft"]["vertices"] = raw["vertices"].clone();
            }
            if self.permits_gap_handoff(steps) {
                args["expected_revision"] = review["revision"].clone();
                result["route"] = json!({"id":"pcb.route","args":args});
                result["next"] = review["next"].clone();
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(x: f64, y: f64) -> Point {
        Point { x, y }
    }
    fn request() -> Value {
        json!({"project":"Demo","project_id":"project","pcb_id":"board","net":"SIG","layer":1,"width_mil":8,
            "path":"x","start_pad":{"component_id":"U","pad_id":"Up1"},"end_pad":{"component_id":"J","pad_id":"Jp2"}})
    }

    #[test]
    fn templates_preserve_order_and_emit_only_nonzero_tracks() {
        let (a, b) = (point(-4., 5.), point(30., -16.));
        assert_eq!(points(Path::Direct, a, b).unwrap(), vec![a, b]);
        assert_eq!(points(Path::X, a, b).unwrap(), vec![a, point(b.x, a.y), b]);
        assert_eq!(points(Path::Y, a, b).unwrap(), vec![a, point(a.x, b.y), b]);
        for path in [Path::Direct, Path::X, Path::Y] {
            for z in [point(24., a.y), point(a.x, 90.)] {
                assert_eq!(points(path, a, z).unwrap(), vec![a, z]);
            }
            assert!(points(path, a, a).is_err());
        }
    }

    #[test]
    fn chamfered_search_uses_the_explicit_wire_format_and_keeps_both_pad_and_clearance_guards() {
        let mut args = request();
        args["path"] = json!("avoid_45");
        let read = |v: &Value| serde_json::from_value::<Draft>(v.clone()).unwrap();
        assert!(read(&args).check().is_err());
        args["min_foreign_copper_gap_mil"] = json!(0.5);
        let draft = read(&args);
        draft.check().unwrap();
        assert_eq!(json!(draft.path), "avoid_45");
        assert!(draft.path.searches());
        let a = point(0., 0.);
        let b = point(12., 12.);
        let raw = json!({"points":[a,point(0.,12.),b]});
        let cut = chamfer::candidate(&raw, a, b, draft.width_mil).unwrap();
        let route = draft.route_args(&"a".repeat(64), &cut);
        assert_eq!(route["start_pad"], args["start_pad"]);
        assert_eq!(route["end_pad"], args["end_pad"]);
        assert_eq!(
            route["steps"],
            json!([{"kind":"track","to":point(0.,8.)},
            {"kind":"track","to":point(4.,12.)},{"kind":"track","to":b}])
        );
        assert_eq!(route["min_foreign_copper_gap_mil"], 0.5);
        assert_eq!(route["min_outline_gap_mil"], 0.);
        args["multilayer"] = json!({"signal_layers":[1,2],"end_layer":1,"via_diameter_mil":8.,
            "via_hole_diameter_mil":4.,"max_vias":1});
        assert!(read(&args).check().is_err());
        args["path"] = json!("avoid45");
        assert!(serde_json::from_value::<Draft>(args).is_err());
    }

    #[test]
    fn diagonal_templates_preserve_exact_pad_centers_and_skip_empty_legs() {
        let a = point(-4.001, 5.002);
        for (b, first, last) in [
            (
                point(30.002, -16.001),
                point(17.002, -16.001),
                point(8.999, 5.002),
            ),
            (
                point(-7.002, 15.003),
                point(-7.002, 8.003),
                point(-4.001, 12.002),
            ),
        ] {
            assert_eq!(
                points(Path::DiagonalFirst, a, b).unwrap(),
                vec![a, first, b]
            );
            assert_eq!(points(Path::DiagonalLast, a, b).unwrap(), vec![a, last, b]);
            assert_eq!(points(Path::DiagonalFirst, b, a).unwrap(), vec![b, last, a]);
            assert_eq!(points(Path::DiagonalLast, b, a).unwrap(), vec![b, first, a]);
        }
        for template in [Path::DiagonalFirst, Path::DiagonalLast] {
            for b in [point(a.x, 8.001), point(11.45, a.y), point(0.002, 9.005)] {
                assert_eq!(points(template, a, b).unwrap(), vec![a, b]);
            }
            let off = point(-0.00012, -0.00012);
            for b in [point(0.00027, 0.00027), point(off.x, 3.)] {
                assert_eq!(points(template, off, b).unwrap(), vec![off, b]);
            }
            assert!(points(template, off, point(3., 2.)).is_err());
            assert!(points(template, point(1e-16, 0.), point(10., 10.)).is_err());
            assert!(points(template, a, a).is_err());
        }
    }

    #[test]
    fn route_handoff_preserves_the_checked_window_and_optional_zero_gap() {
        let mut v = request();
        let take = |v| serde_json::from_value::<Draft>(v).unwrap();
        let poly = [point(4., 8.), point(4., 40.)];
        let id = "f".repeat(64);
        let args = take(v.clone()).route_args(&id, &poly);
        assert!(args.get("min_outline_gap_mil").is_none());
        assert!(args.get("min_foreign_copper_gap_mil").is_none());
        assert_eq!(args["window_id"], id);
        assert_eq!(args["steps"], json!([{"kind":"track","to":poly[1]}]));
        assert!(serde_json::from_value::<Route>(args).is_ok());
        v["min_outline_gap_mil"] = json!(0.);
        v["min_foreign_copper_gap_mil"] = json!(0.);
        let strict = take(v.clone()).route_args(&id, &poly);
        assert_eq!(strict["min_foreign_copper_gap_mil"], 0.);
        assert!(serde_json::from_value::<Route>(strict).is_ok());
        let draft = take(v.clone());
        let ok =
            json!({"route_constraints":{"foreign_copper":{"state":"met","requested_gap_mil":0}}});
        assert!(draft.permits_gap_handoff(&[ok.clone(), ok.clone()]));
        for row in [
            Value::Null,
            json!({"route_constraints":{"foreign_copper":{"state":"unverified","requested_gap_mil":0}}}),
            json!({"route_constraints":{"foreign_copper":{"state":"met","requested_gap_mil":1}}}),
        ] {
            assert!(!draft.permits_gap_handoff(&[ok.clone(), row]));
        }
        let mut invalid = v.clone();
        invalid["min_foreign_copper_gap_mil"] = json!(-0.1);
        assert!(take(invalid).check().is_err());
        assert_eq!(
            take(v.clone()).route_args(&id, &poly)["min_outline_gap_mil"],
            0.
        );
        v["end_pad"]["pad_id"] = v["start_pad"]["pad_id"].clone();
        assert!(take(v).check().is_err());
    }

    #[test]
    fn an_unverified_or_stale_anchor_cannot_release_a_draft() {
        let p = Observation {
            component_id: "U".into(),
            pad_id: "Up1".into(),
            number: "01".into(),
            at: point(0., 0.),
        };
        let r = json!({"state":"met","pad_id":"Up1","component_id":"U","source_local_id":"p1","pad_number":"01"});
        assert!(corroborated(&r, &p).unwrap());
        for (k, v) in [
            ("pad_id", "p1"),
            ("source_local_id", "Up1"),
            ("pad_number", "1"),
        ] {
            let mut changed = r.clone();
            changed[k] = json!(v);
            assert!(corroborated(&changed, &p).is_err());
        }
        assert!(!corroborated(&json!({"state":"unverified"}), &p).unwrap());
    }
}
