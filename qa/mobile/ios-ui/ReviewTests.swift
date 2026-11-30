import XCTest

final class ReviewTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "com.matrixkeep.app.staging")

    func named(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", text)).firstMatch
    }

    func assertScreen(_ label: String) throws {
        guard named(label).waitForExistence(timeout: 35) else {
            if label == "Passport snapshot" {
                for issue in ["Invalid login credentials","missing entitlement","-34018","Network request failed","Failed to fetch","secure storage"] {
                    if app.descendants(matching: .any).matching(NSPredicate(format:"label CONTAINS[c] %@",issue)).firstMatch.exists {
                        print("Staging sign-in diagnostic: " + issue)
                    }
                }
                if named("Open your workspace").exists { print("Open your workspace remains") }
            }
            throw NSError(domain: "MobileReview", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing screen: " + label])
        }
    }

    // Screenshots are captured only after checking a known fictional signed-in record.
    func capture(_ name: String, _ expected: String) throws {
        try assertScreen(expected)
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    func testStagingSession() throws {
        continueAfterFailure = false
        app.launch()
        try assertScreen("Open your workspace")
        let email = app.webViews.textFields.firstMatch
        let password = app.webViews.secureTextFields.firstMatch
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        XCTAssertTrue(password.exists)
        email.tap()
        email.typeText("metrixkeepai+mobile-review-v1@gmail.com")
        let credential = try String(contentsOf: XCTUnwrap(Bundle(for: type(of: self)).url(forResource: "review", withExtension: "txt")), encoding: .utf8)
        XCTAssertEqual(email.value as? String,"metrixkeepai+mobile-review-v1@gmail.com","Email entry mismatch")
        password.tap()
        password.typeText(credential)
        if let masked = password.value as? String {
            XCTAssertTrue(masked.count == credential.count, "Password entry length mismatch")
        }
        named("Open your workspace").tap()
        named("Sign in").tap()
        try capture("home", "Passport snapshot")
        app.terminate()
        app.launch()
        try assertScreen("Passport snapshot")
        named("Add").tap()
        try capture("add-anything", "Scan receipt")
        named("Passports").tap()
        let search = app.webViews.searchFields.firstMatch
        if search.waitForExistence(timeout: 3) {
            search.tap()
            search.typeText("Cedar House")
            named("Your records").tap()
        }
        let row = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Cedar House")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "Missing screen: Cedar House")
        for _ in 0..<4 where !row.isHittable { app.swipeUp() }
        row.tap()
        try capture("property-passport", "Record details")
        named("Sera").tap()
        try capture("sera", "Ask Sera")
    }
}
