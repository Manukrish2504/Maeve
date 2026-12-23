import SwiftUI

/// SPEC §4.8 `products` card: grid (2 columns on iPhone, 3 on Mac/iPad) or list; `kind` selects the button set;
/// every button sends a `user_message` with an `intent` (PROTOCOL §6.1). Tap → details panel (Mac) / sheet (iOS).
struct ChatProductsCard: View {
    @Environment(AppModel.self) private var model
    @Environment(ChatSession.self) private var session
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    #endif
    let card: ProductsCard
    let message: Message
    @State private var failure: String?

    private var actions: [IntentType] { card.actions.isEmpty ? Self.defaultActions(card.kind) : card.actions }
    private var merchant: String? { card.cart?.merchant ?? card.products.first?.merchant }

    private var columns: Int {
        #if os(macOS)
        return 3
        #else
        return sizeClass == .regular ? 3 : 2
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            if let title = card.title, !title.isEmpty {
                ChatCardHeader(title, subtitle: card.cart?.merchant, systemImage: Self.icon(card.kind))
            }
            if card.layout == .list {
                ForEach(card.products) { product in
                    row(product)
                    if product.id != card.products.last?.id { Divider().overlay(MaeveColor.hairline) }
                }
            } else {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: MaeveSpace.m, alignment: .top), count: columns),
                          spacing: MaeveSpace.l) {
                    ForEach(card.products) { tile($0) }
                }
            }
            footer
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
    }

    // MARK: Items

    private func tile(_ product: Product) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Button { session.product = ChatProductSelection(card: card, product: product) } label: {
                VStack(alignment: .leading, spacing: 3) {
                    image(product)
                        .aspectRatio(1, contentMode: .fit)
                        .frame(maxWidth: .infinity)
                        .clipShape(.rect(cornerRadius: MaeveRadius.tile, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: MaeveRadius.tile, style: .continuous).strokeBorder(MaeveColor.hairline))
                        .padding(.bottom, 5)
                    Text(product.name).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
                        .lineLimit(2).multilineTextAlignment(.leading)
                    if let subtitle = product.subtitle, !subtitle.isEmpty {
                        Text(subtitle).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(2)
                    }
                    HStack(alignment: .firstTextBaseline) {
                        Text(product.priceDisplay).font(MaeveFont.bodyEmphasized).foregroundStyle(MaeveColor.textPrimary)
                        Spacer(minLength: 0)
                        rating(product)
                    }
                    if let merchant = product.merchant {
                        Text(merchant).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                    if let note = product.note, !note.isEmpty {
                        Text(note).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).lineLimit(1)
                    }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(accessibility(product))
            .accessibilityHint("Shows details")
            .contextMenu { detailsButton(product) }
            itemButtons(product)
        }
    }

    private func row(_ product: Product) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Button { session.product = ChatProductSelection(card: card, product: product) } label: {
                HStack(alignment: .top, spacing: MaeveSpace.m) {
                    image(product).frame(width: 64, height: 64)
                        .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(product.name).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
                            .lineLimit(2).multilineTextAlignment(.leading)
                        if let subtitle = product.subtitle, !subtitle.isEmpty {
                            Text(subtitle).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(2)
                        }
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(product.priceDisplay).font(MaeveFont.bodyEmphasized).foregroundStyle(MaeveColor.textPrimary)
                            if let merchant = product.merchant {
                                Text("· \(merchant)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                            }
                            rating(product)
                        }
                        if let note = product.note, !note.isEmpty {
                            Text(note).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(accessibility(product))
            .accessibilityHint("Shows details")
            .contextMenu { detailsButton(product) }
            itemButtons(product).padding(.leading, 76)
        }
    }

    @ViewBuilder private func image(_ product: Product) -> some View {
        if let source = product.image, !source.isEmpty {
            ChatRemoteImage(source: source)
        } else {
            ZStack {
                Rectangle().fill(MaeveColor.fillMuted)
                Image(systemName: Self.icon(card.kind)).font(.system(size: 24)).foregroundStyle(MaeveColor.textTertiary)
            }
        }
    }

    @ViewBuilder private func rating(_ product: Product) -> some View {
        if let rating = product.rating {
            HStack(spacing: 2) {
                Image(systemName: "star.fill").font(.system(size: 9)).foregroundStyle(MaeveColor.warning)
                Text(rating.formatted(.number.precision(.fractionLength(1)))).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textPrimary)
                if let reviews = product.reviews {
                    Text("(\(reviews.formatted()))").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                }
            }
            .accessibilityLabel("Rated \(rating.formatted(.number.precision(.fractionLength(1))))\(product.reviews.map { " by \($0) reviews" } ?? "")")
        }
    }

    /// Capsule Add to cart / Buy (Book / Directions for other kinds): the buying action is primary. Side by side when they
    /// fit the tile, stacked full-width when they don't (iPhone's two-column grid).
    private func itemButtons(_ product: Product) -> some View {
        let types = Array(actions.filter { [.addToCart, .buy, .book, .directions].contains($0) }.prefix(2))
        func buttons(fullWidth: Bool) -> some View {
            ForEach(Array(types.enumerated()), id: \.offset) { _, type in
                Button(ChatIntentText.label(type)) { send(type, product: product) }
                    .buttonStyle(.capsule(type == .buy || type == .book ? .primary : .secondary, fullWidth: fullWidth))
            }
        }
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { buttons(fullWidth: false) }
            VStack(spacing: 6) { buttons(fullWidth: true) }
        }
    }

    private func detailsButton(_ product: Product) -> some View {
        Button("Details", systemImage: "info.circle") { session.product = ChatProductSelection(card: card, product: product) }
    }

    @ViewBuilder private var footer: some View {
        if let cart = card.cart, let merchant = cart.merchant {
            Label("Cart at \(merchant) · ^[\(cart.count ?? 0) item](inflect: true)", systemImage: "cart")
                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
        }
        if actions.contains(.viewMore) || (merchant != nil && (actions.contains(.viewCart) || actions.contains(.checkout))) {
            HStack(spacing: MaeveSpace.s) {
                if actions.contains(.viewMore) { Button("View more") { send(.viewMore, product: nil) }.buttonStyle(.capsule()) }
                if actions.contains(.viewCart), merchant != nil { Button("View cart") { send(.viewCart, product: nil) }.buttonStyle(.capsule()) }
                if actions.contains(.checkout), merchant != nil { Button("Checkout") { send(.checkout, product: nil) }.buttonStyle(.capsule(.primary)) }
            }
        }
    }

    private func accessibility(_ product: Product) -> String {
        "\(product.name), \(product.priceDisplay)\(product.merchant.map { " at \($0)" } ?? "")"
    }

    private func send(_ type: IntentType, product: Product?) {
        let text = ChatIntentText.text(type, product: product, merchant: merchant, variant: nil)
        let intent = Intent(type: type, cardId: card.id, productId: product?.id)
        Task { do { try await model.sendMessage(text, threadId: message.threadId, intent: intent) } catch { failure = error.localizedDescription } }
    }

    /// SPEC §4.8: `products` → Add to cart · Buy · Visit · View more; `flights|hotels` → Book · Visit; `places` → Book · Visit · Directions.
    nonisolated static func defaultActions(_ kind: ProductsKind) -> [IntentType] {
        switch kind {
        case .flights, .hotels: [.book, .visit]
        case .places: [.book, .visit, .directions]
        default: [.addToCart, .buy, .visit, .viewMore]
        }
    }

    nonisolated static func icon(_ kind: ProductsKind) -> String {
        switch kind {
        case .flights: "airplane"
        case .hotels: "bed.double"
        case .places: "mappin.and.ellipse"
        default: "bag"
        }
    }
}

/// Product details (SPEC §4.8): gallery with thumbnails and prev/next, subtitle, merchant, rating, price,
/// variant picker, buttons by `kind`, Show similar, View cart / Checkout.
struct ChatProductDetails: View {
    @Environment(AppModel.self) private var model
    let selection: ChatProductSelection
    let onClose: () -> Void
    @State private var imageIndex = 0
    @State private var chosen: [String: String] = [:]
    @State private var failure: String?

    private var product: Product { selection.product }
    private var card: ProductsCard { selection.card }
    private var images: [String] {
        let all = product.images ?? []
        return (all.isEmpty ? [product.image].compactMap { $0 } : all).filter { !$0.isEmpty }
    }
    private var actions: [IntentType] { card.actions.isEmpty ? ChatProductsCard.defaultActions(card.kind) : card.actions }
    private var merchant: String? { product.merchant ?? card.cart?.merchant }
    /// The first variant with a chosen option travels as `intent.variant` (PROTOCOL §6.1).
    private var variant: IntentVariant? {
        for item in product.variants ?? [] { if let option = chosen[item.name], !option.isEmpty { return IntentVariant(name: item.name, option: option) } }
        return nil
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: MaeveSpace.s) {
                Button("Back", systemImage: "chevron.left") { onClose() }.buttonStyle(.icon)
                Text(product.name).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                Spacer()
                Button("Close", systemImage: "xmark") { onClose() }.buttonStyle(.icon)
            }
            .padding(.horizontal, MaeveSpace.m).padding(.vertical, MaeveSpace.s)
            Divider().overlay(MaeveColor.hairline)
            ScrollView {
                VStack(alignment: .leading, spacing: MaeveSpace.m) {
                    gallery
                    Text(product.name).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                    if let subtitle = product.subtitle, !subtitle.isEmpty {
                        Text(subtitle).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                    }
                    HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.s) {
                        Text(product.priceDisplay).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                        if let rating = product.rating {
                            Label("\(rating.formatted(.number.precision(.fractionLength(1))))\(product.reviews.map { " (\($0.formatted()))" } ?? "")", systemImage: "star.fill")
                                .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                        }
                    }
                    if let merchant {
                        Label(merchant, systemImage: "storefront").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                    }
                    if let note = product.note, !note.isEmpty {
                        Text(note).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
                    }
                    ForEach(product.variants ?? [], id: \.name) { variant in
                        MaeveDropdown(variant.name, selection: binding(variant.name),
                                      options: [MaeveOption(value: "", label: "Choose")] + variant.options.map { MaeveOption(value: $0, label: $0) })
                    }
                    buttons
                    if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
                }
                .padding(MaeveSpace.l)
            }
        }
        .background { MaeveBackdrop() }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
    }

    @ViewBuilder private var gallery: some View {
        if !images.isEmpty {
            ZStack {
                ChatRemoteImage(source: images[min(imageIndex, images.count - 1)], fill: false)
                    .frame(maxWidth: .infinity).frame(height: 240)
                    .padding(MaeveSpace.m)
                    .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.tile, style: .continuous))
                if images.count > 1 {
                    HStack {
                        Button("Previous image", systemImage: "chevron.left") { imageIndex = (imageIndex - 1 + images.count) % images.count }
                        Spacer()
                        Button("Next image", systemImage: "chevron.right") { imageIndex = (imageIndex + 1) % images.count }
                    }
                    .buttonStyle(.icon(filled: true)).padding(MaeveSpace.s)
                }
            }
            if images.count > 1 {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(Array(images.enumerated()), id: \.offset) { index, source in
                            Button { imageIndex = index } label: {
                                ChatRemoteImage(source: source).frame(width: 56, height: 56)
                                    .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: MaeveRadius.inner, style: .continuous)
                                        .strokeBorder(index == imageIndex ? MaeveColor.accent : .clear, lineWidth: 2))
                            }
                            .buttonStyle(.pressable)
                            .accessibilityLabel("Image \(index + 1) of \(images.count)")
                        }
                    }
                }
            }
        }
    }

    private var buttons: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), spacing: MaeveSpace.s)], alignment: .leading, spacing: MaeveSpace.s) {
                ForEach(Array(actions.filter { [.addToCart, .buy, .book, .visit, .directions].contains($0) }.enumerated()), id: \.offset) { _, type in
                    Button(ChatIntentText.label(type)) { send(type, product: product) }
                        .buttonStyle(.capsule(type == .buy || type == .book ? .primary : .secondary, fullWidth: true))
                }
            }
            HStack(spacing: MaeveSpace.s) {
                Button("Show similar") { send(.viewMore, product: product) }.buttonStyle(.capsule())
                if merchant != nil, actions.contains(.viewCart) || card.cart != nil {
                    Button("View cart") { send(.viewCart, product: nil) }.buttonStyle(.capsule())
                }
                if merchant != nil, actions.contains(.checkout) || card.cart != nil {
                    Button("Checkout") { send(.checkout, product: nil) }.buttonStyle(.capsule())
                }
            }
            if let cart = card.cart, let cartMerchant = cart.merchant {
                Label("Cart at \(cartMerchant) · ^[\(cart.count ?? 0) item](inflect: true)", systemImage: "cart")
                    .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
        }
    }

    private func binding(_ name: String) -> Binding<String> {
        Binding(get: { chosen[name] ?? "" }, set: { chosen[name] = $0.isEmpty ? nil : $0 })
    }

    private func send(_ type: IntentType, product: Product?) {
        let variant = type == .addToCart ? self.variant : nil
        let text = ChatIntentText.text(type, product: product, merchant: merchant, variant: variant)
        let intent = Intent(type: type, cardId: card.id, productId: product?.id, variant: variant)
        // The panel only opens from the visible thread, which is where the card's message lives.
        Task { do { try await model.sendMessage(text, threadId: model.selectedThreadId, intent: intent) } catch { failure = error.localizedDescription } }
    }
}
