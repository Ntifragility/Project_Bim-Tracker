//! `validator.json` (7) vectors as Rust tests.

use super::*;

fn element(system_tag: &str, element_tag: &str) -> ValidElement {
    ValidElement {
        model_id: String::new(),
        system_tag: system_tag.to_string(),
        tag: String::new(),
        element_tag: element_tag.to_string(),
    }
}

fn excel(row: u32, tag: &str) -> ExcelTag {
    ExcelTag {
        row_number: row,
        tag: tag.to_string(),
    }
}

fn codes(report: &IntegrityReport) -> Vec<&str> {
    report.errors.iter().map(|e| e.code.as_str()).collect()
}

fn wcodes(report: &IntegrityReport) -> Vec<&str> {
    report.warnings.iter().map(|w| w.code.as_str()).collect()
}

#[test]
fn vec_accept_unique_matched() {
    let r = validate_tag_integrity(&[element(" CT-001 ", "CT-001-C001")], &[excel(2, "ct-001")]);
    assert!(r.valid);
    assert!(r.errors.is_empty());
    assert!(r.warnings.is_empty());
    assert_eq!(
        r.counts,
        IntegrityCounts {
            ifc_tags: 1,
            excel_tags: 1,
            matched_tags: 1,
            errors: 0,
            warnings: 0,
        }
    );
}

#[test]
fn vec_duplicates_and_blanks() {
    let r = validate_tag_integrity(
        &[
            element("CT-001", "CT-001-C001"),
            element("ct-001", "ct-001-c001"),
        ],
        &[excel(2, "CT-001"), excel(3, " ct-001 "), excel(4, " ")],
    );
    assert!(!r.valid);
    assert_eq!(codes(&r), vec!["duplicate-unique-tag"]);
    assert_eq!(wcodes(&r), vec!["duplicate-excel-tag", "blank-excel-tag"]);
    assert_eq!(
        r.counts,
        IntegrityCounts {
            ifc_tags: 1,
            excel_tags: 3,
            matched_tags: 2,
            errors: 1,
            warnings: 2,
        }
    );
}

#[test]
fn vec_duplicate_component_message() {
    let r = validate_tag_integrity(
        &[
            element("CT-001", "CT-001-C001"),
            element("ct-001", "ct-001-c001"),
        ],
        &[excel(2, "CT-001")],
    );
    assert!(!r.valid);
    assert_eq!(r.errors[0].code, "duplicate-unique-tag");
    assert!(r.errors[0].message.contains("used by 2 IFC elements"));
}

#[test]
fn vec_missing_element_tag() {
    let r = validate_tag_integrity(&[element("SYS", "")], &[]);
    assert!(r.valid);
    assert!(r.errors.is_empty());
}

#[test]
fn vec_unmatched_are_warnings() {
    let r = validate_tag_integrity(
        &[element("IFC-ONLY", "IFC-ONLY-C001")],
        &[excel(2, "EXCEL-ONLY")],
    );
    assert!(r.valid);
    assert_eq!(
        wcodes(&r),
        vec!["unassigned-excel-tags", "ifc-tags-missing-from-excel"]
    );
    assert_eq!(
        r.counts,
        IntegrityCounts {
            ifc_tags: 1,
            excel_tags: 1,
            matched_tags: 0,
            errors: 0,
            warnings: 2,
        }
    );
}

#[test]
fn vec_no_excel_list_ok() {
    let r = validate_tag_integrity(&[element("SYS-001", "SYS-001-C001")], &[]);
    assert!(r.valid);
    assert_eq!(
        r.counts,
        IntegrityCounts {
            ifc_tags: 1,
            excel_tags: 0,
            matched_tags: 0,
            errors: 0,
            warnings: 0,
        }
    );
}

#[test]
fn vec_empty_input_ok() {
    let r = validate_tag_integrity(&[], &[]);
    assert!(r.valid);
    assert_eq!(r.counts, IntegrityCounts::default());
}

#[test]
fn same_tag_in_separate_ifcs_is_valid() {
    let a = element("AT8", "AT8.01.03");
    let mut b = a.clone();
    b.model_id = "B".to_string();
    assert!(validate_tag_integrity(&[a, b], &[]).valid);
}

#[test]
fn excel_issues_only_warn() {
    let r = validate_tag_integrity(
        &[element("AT8", "AT8.01.03")],
        &[excel(2, "X"), excel(3, " x "), excel(4, " ")],
    );
    assert!(r.valid);
    assert!(r.errors.is_empty());
    assert_eq!(r.warnings.len(), 4);
}
