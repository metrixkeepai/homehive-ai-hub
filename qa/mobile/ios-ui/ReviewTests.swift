import XCTest

final class ReviewTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "com.matrixkeep.app.staging")

    func named(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", text)).firstMatch
    }

    func assertScreen(_ label: String) throws {
        guard named(label).waitForExistence(timeout: 35) else {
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
        password.tap()
        password.typeText(credential)
        named("Open your workspace").tap()
        named("Sign in").tap()
        try capture("home", "Passport snapshot")
        named("Add").tap()
        try capture("add-anything", "Scan receipt")
        named("Passports").tap()
        try assertScreen("Cedar House")
        named("Cedar House").tap()
        try capture("property-passport", "Record details")
        app.terminate()
        app.launch()
        try assertScreen("Passport snapshot")
        named("Sera").tap()
        try capture("sera", "Ask Sera")
    }
}
