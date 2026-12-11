sap.ui.define(
  [
    "../controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageBox",
    "sap/ui/core/Fragment",
    "sap/ui/model/Sorter",
  ],
  function (Controller, JSONModel, MessageBox, Fragment, Sorter) {
    "use strict";

    // Everything except the client name sorts as a number.
    var NUMERIC_SORT_KEYS = ["od", "billed", "paid", "writtenOff", "balance"];

    var MONTH_NAMES = [
      "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
      "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"
    ];

    function money(n) {
      return (parseFloat(n) || 0).toLocaleString("en-IN");
    }

    // dd-MM-yyyy, matching how dates are shown everywhere else on screen.
    function displayDate(sIso) {
      var a = String(sIso || "").split("-");
      return a.length === 3 ? a[2] + "-" + a[1] + "-" + a[0] : sIso;
    }

    // A negative balance means the client has paid ahead.
    function balanceState(n) {
      if (n > 0) { return "Error"; }
      if (n < 0) { return "Success"; }
      return "None";
    }

    return Controller.extend("Hisab.Hisab.controller.ClientLedger", {
      onInit: function () {
        this.oRouter = sap.ui.core.UIComponent.getRouterFor(this);
        this.http = "http://";
        this.uri = this.http + this.getHost();
        this.oRouter
          .getRoute("ClientLedger")
          .attachPatternMatched(this._handleRouteMatched, this);
      },

      _handleRouteMatched: function () {
        // A sap.m.Select falls back to its first item, so getSelectedKey never
        // comes back empty and cannot say whether the user has picked anything.
        // Without a flag the guard here never passed and both tabs opened on
        // January 2024 - the first entry in each list.
        if (!this._bPeriodSet) {
          this._bPeriodSet = true;
          var oNow = new Date();
          var sMonth = ("0" + (oNow.getMonth() + 1)).slice(-2);
          var sYear = oNow.getFullYear().toString();
          this.byId("idBalMonth").setSelectedKey(sMonth);
          this.byId("idBalYear").setSelectedKey(sYear);
          this.byId("idLedgerMonth").setSelectedKey(sMonth);
          this.byId("idLedgerYear").setSelectedKey(sYear);
          this.byId("idLedgerToMonth").setSelectedKey(sMonth);
          this.byId("idLedgerToYear").setSelectedKey(sYear);
        }
        this._loadClients();
      },

      onpressBack: function () {
        this.oRouter.navTo("Main");
      },

      onTabSelect: function (oEvent) {
        if (oEvent.getParameter("key") === "all" &&
            !this.getView().getModel("balanceModel")) {
          this._loadBalances();
        }
      },

      _loadClients: function () {
        var that = this;
        $.ajax({
          url: this.uri,
          type: "POST",
          data: { method: "getAllClients" },
          dataType: "json",
          success: function (clients) {
            var oModel = new JSONModel({ Clients_results: clients || [] });
            oModel.setSizeLimit(1000);
            that.getView().setModel(oModel, "ClientModel");
          },
        });
      },

      // ==================== ONE CLIENT ====================

      // Picking a client no longer fetches anything - the client, month and
      // year are chosen first and only this button goes to the server.
      onShowLedger: function () {
        var sClient = this.byId("idLedgerClient").getSelectedKey();
        if (!sClient) {
          MessageBox.information("Pick a client first");
          return;
        }
        var iFromMonth = parseInt(this.byId("idLedgerMonth").getSelectedKey(), 10);
        var iFromYear = parseInt(this.byId("idLedgerYear").getSelectedKey(), 10);
        var iToMonth = parseInt(this.byId("idLedgerToMonth").getSelectedKey(), 10);
        var iToYear = parseInt(this.byId("idLedgerToYear").getSelectedKey(), 10);

        // Caught here as well as on the server, so the mistake is pointed out
        // without a round trip.
        if (iFromYear * 100 + iFromMonth > iToYear * 100 + iToMonth) {
          MessageBox.error("The From month cannot be later than the To month");
          return;
        }

        this._loadLedger(sClient, iFromMonth, iFromYear, iToMonth, iToYear);
      },

      // A month in the breakdown opens its own invoice. Every factory is
      // included, because the ledger does not split its billing by office
      // either - so the invoice total is the Billed figure on that row.
      onOpenMonthInvoice: function (oEvent) {
        var oCtx = oEvent.getSource().getBindingContext("ledgerModel");
        var oModel = this.getView().getModel("ledgerModel");
        if (!oCtx || !oModel) {
          return;
        }
        var oRow = oCtx.getObject();
        var sClient = oModel.getProperty("/client");
        if (!sClient) {
          return;
        }
        var sData = JSON.stringify({
          Client: sClient,
          month: (oRow.month < 10 ? "0" : "") + oRow.month,
          year: String(oRow.year),
          machineType: "All",
          officeType: "All",
        });
        // Its own tab, because the invoice's back button leads to Client
        // Payment rather than here - this way the statement is never lost.
        // The host comes from where the app is actually running, so this
        // works on the office machine as well as on localhost.
        window.open(window.location.href.split("#")[0] + "#/Invoice/" + sData, "_blank");
      },

      _loadLedger: function (sClient, iFromMonth, iFromYear, iMonth, iYear) {
        var that = this;
        sap.ui.core.BusyIndicator.show(0);
        $.ajax({
          url: this.uri,
          type: "POST",
          data: {
            method: "getClientLedger",
            data: JSON.stringify({
              client: sClient,
              fromMonth: iFromMonth,
              fromYear: iFromYear,
              month: iMonth,
              year: iYear,
            }),
          },
          dataType: "json",
          success: function (res) {
            sap.ui.core.BusyIndicator.hide();
            if (!res || res.status !== "success") {
              MessageBox.error((res && res.error) || "Could not load the ledger");
              return;
            }
            that._setLedgerModel(res);
          },
          error: function (request) {
            sap.ui.core.BusyIndicator.hide();
            MessageBox.error("Could not load the ledger: " + request.responseText);
          },
        });
      },

      _setLedgerModel: function (res) {
        res.payments = (res.payments || []).map(function (p) {
          p.amountText = money(p.amount);
          p.isWriteoff = p.type === "writeoff";
          // A negative write-off is an advance the client let go of, which is
          // the opposite movement and has to say so.
          p.typeLabel = p.isWriteoff
            ? (p.amount < 0 ? "Advance written off" : "Write off / Less")
            : "Payment";
          // Labelled in words as well as colour, because this gets printed.
          p.highlight = p.isWriteoff ? "Warning" : (p.inMonth ? "Success" : "None");
          return p;
        });

        res.months = (res.months || []).map(function (m) {
          m.label = MONTH_NAMES[m.month - 1] + " " + m.year;
          m.odText = money(m.od);
          m.billedText = money(m.billed);
          m.paidText = money(m.paid);
          m.writtenOffText = money(m.writtenOff);
          m.balanceText = money(m.balance);
          m.balanceState = balanceState(m.balance);
          return m;
        });
        // A single month needs no breakdown: the figures above already say it.
        res.hasMonths = res.months.length > 1;

        var sFrom = MONTH_NAMES[res.fromMonth - 1] + " " + res.fromYear;
        var sTo = MONTH_NAMES[res.month - 1] + " " + res.year;
        res.periodLabel = sFrom === sTo ? sTo : sFrom + "  to  " + sTo;

        // The opening balance stands in for everything before the day it was
        // struck, so a statement cannot begin earlier than that.
        if (res.clamped) {
          var sAsked = MONTH_NAMES[res.requestedFromMonth - 1] + " " + res.requestedFromYear;
          res.clampedText = "This client's opening balance was set as at "
            + displayDate(res.openingDate) + ", and it already covers everything before "
            + "that day. The statement therefore starts at " + sFrom
            + " rather than " + sAsked + ".";
        }
        res.paymentsTitle = "Payments & Write-offs (" + res.payments.length + ")";
        res.odText = money(res.od);
        res.odState = balanceState(res.od);
        res.billedText = money(res.billed);
        res.paidText = money(res.paid);
        res.writtenOff = res.writtenOff || 0;
        res.writtenOffText = money(res.writtenOff);
        res.hasWrittenOff = res.writtenOff !== 0;
        res.balanceText = money(res.balance);
        res.balanceState = balanceState(res.balance);

        var oModel = new JSONModel(res);
        oModel.setSizeLimit(1000);
        this.getView().setModel(oModel, "ledgerModel");
      },

      // ==================== ALL CLIENTS ====================

      onBalancePeriodChange: function () {
        this._loadBalances();
      },

      _loadBalances: function () {
        var that = this;
        var sMonth = this.byId("idBalMonth").getSelectedKey();
        var sYear = this.byId("idBalYear").getSelectedKey();
        if (!sMonth || !sYear) {
          return;
        }

        sap.ui.core.BusyIndicator.show(0);
        $.ajax({
          url: this.uri,
          type: "POST",
          data: {
            method: "getClientBalances",
            data: JSON.stringify({ month: parseInt(sMonth, 10), year: parseInt(sYear, 10) }),
          },
          dataType: "json",
          success: function (res) {
            sap.ui.core.BusyIndicator.hide();
            if (!res || res.status !== "success") {
              MessageBox.error((res && res.error) || "Could not load balances");
              return;
            }
            that._setBalanceModel(res.rows || []);
          },
          error: function (request) {
            sap.ui.core.BusyIndicator.hide();
            MessageBox.error("Could not load balances: " + request.responseText);
          },
        });
      },

      _setBalanceModel: function (rows) {
        rows = rows.map(function (r) {
          r.odText = money(r.od);
          r.billedText = money(r.billed);
          r.paidText = money(r.paid);
          r.writtenOffText = money(r.writtenOff);
          r.balanceText = money(r.balance);
          r.balanceState = balanceState(r.balance);
          return r;
        });

        var oModel = new JSONModel({ all: rows, visible: rows });
        oModel.setSizeLimit(2000);
        this.getView().setModel(oModel, "balanceModel");

        this._applyBalanceFilters();
        // A new model means a new binding, so the chosen order has to be put
        // back on it or changing the month would silently reset the sort.
        this._applyBalanceSorter();
      },

      // The search box and the dues-only checkbox narrow the same list, so both
      // are applied together against the untouched `all` copy.
      onSearchBalances: function () {
        this._applyBalanceFilters();
      },

      _applyBalanceFilters: function () {
        var oModel = this.getView().getModel("balanceModel");
        if (!oModel) {
          return;
        }
        var sQuery = (this.byId("idBalanceSearch").getValue() || "").trim().toLowerCase();
        var bOnlyDues = this.byId("idOnlyDues").getSelected();

        var visible = (oModel.getProperty("/all") || []).filter(function (r) {
          if (bOnlyDues && r.balance === 0) {
            return false;
          }
          return !sQuery || r.client.toLowerCase().indexOf(sQuery) > -1;
        });
        oModel.setProperty("/visible", visible);

        var total = visible.reduce(function (s, r) { return s + r.balance; }, 0);
        this.byId("idBalanceTitle").setText(
          "Client Balances (" + visible.length + ")  -  Total " + money(total)
        );
      },

      onSortBalances: function () {
        var that = this;
        if (this._pBalanceSort) {
          this._pBalanceSort.then(function (oDialog) {
            oDialog.open();
          });
          return;
        }
        this._pBalanceSort = Fragment.load({
          id: this.getView().getId(),
          name: "Hisab.Hisab.fragments.ClientBalanceSort",
          controller: this,
        }).then(function (oDialog) {
          that.getView().addDependent(oDialog);
          oDialog.open();
          return oDialog;
        });
      },

      onBalanceSortConfirm: function (oEvent) {
        var oItem = oEvent.getParameter("sortItem");
        if (!oItem) {
          return;
        }
        this._sBalanceSortKey = oItem.getKey();
        this._bBalanceSortDesc = oEvent.getParameter("sortDescending");
        this._applyBalanceSorter();
      },

      _applyBalanceSorter: function () {
        if (!this._sBalanceSortKey) {
          return;
        }
        var oBinding = this.byId("idBalanceTable").getBinding("items");
        if (!oBinding) {
          return;
        }
        var oSorter = new Sorter(this._sBalanceSortKey, this._bBalanceSortDesc);
        if (NUMERIC_SORT_KEYS.indexOf(this._sBalanceSortKey) > -1) {
          oSorter.fnCompare = function (a, b) {
            return (parseFloat(a) || 0) - (parseFloat(b) || 0);
          };
        }
        oBinding.sort(oSorter);
      },

      // ==================== PRINT ====================

      onPrintLedger: function () {
        var bAll = this.byId("idLedgerTabs").getSelectedKey() === "all";
        var oModel = this.getView().getModel(bAll ? "balanceModel" : "ledgerModel");
        if (!oModel) {
          MessageBox.information("Nothing to print yet");
          return;
        }

        var esc = function (t) {
          return String(t == null ? "" : t)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        };
        var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Client Ledger</title>';
        html += '<style>';
        html += '* { margin: 0; padding: 0; box-sizing: border-box; }';
        html += 'body { font-family: "72", Arial, Helvetica, sans-serif; color: #32363a; padding: 30px; }';
        html += 'h1 { text-align: center; font-size: 22px; margin-bottom: 4px; }';
        html += 'h2 { text-align: center; font-size: 15px; font-weight: normal; color: #6a6d70; margin-bottom: 20px; }';
        html += 'table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 14px; }';
        html += 'th { background: #f2f2f2; border: 1px solid #bbb; padding: 7px 9px; text-align: left; }';
        html += 'td { border: 1px solid #bbb; padding: 5px 9px; }';
        html += 'th.num, td.num { text-align: right; }';
        html += '.total td { font-weight: bold; background: #f2f2f2; }';
        html += '</style></head><body>';

        if (bAll) {
          var rows = oModel.getProperty("/visible") || [];
          html += '<h1>Client Balances</h1>';
          html += '<h2>' + esc(this.byId("idBalMonth").getSelectedItem().getText()) + ' ' +
            esc(this.byId("idBalYear").getSelectedKey()) + '</h2>';
          html += '<table><tr><th>Client</th><th class="num">OD</th><th class="num">Billed</th>'
            + '<th class="num">Paid</th><th class="num">Less</th><th class="num">Balance</th></tr>';
          var t = 0;
          rows.forEach(function (r) {
            t += r.balance;
            html += '<tr><td>' + esc(r.client) + '</td><td class="num">' + r.odText
              + '</td><td class="num">' + r.billedText + '</td><td class="num">' + r.paidText
              + '</td><td class="num">' + r.writtenOffText
              + '</td><td class="num">' + r.balanceText + '</td></tr>';
          });
          html += '<tr class="total"><td colspan="5">Total</td><td class="num">' + money(t) + '</td></tr>';
          html += '</table>';
        } else {
          var d = oModel.getData();
          html += '<h1>' + esc(d.client) + '</h1>';
          html += '<h2>' + esc(d.periodLabel) + '</h2>';
          html += '<table><tr><th class="num">OD</th><th class="num">Billed</th>'
            + '<th class="num">Paid</th><th class="num">Written Off</th>'
            + '<th class="num">Balance</th></tr>';
          html += '<tr class="total"><td class="num">' + d.odText + '</td><td class="num">' + d.billedText
            + '</td><td class="num">' + d.paidText + '</td><td class="num">' + d.writtenOffText
            + '</td><td class="num">' + d.balanceText + '</td></tr>';
          html += '</table>';

          if (d.hasMonths) {
            html += '<h2 style="text-align:left;margin:18px 0 8px">Month by Month</h2>';
            html += '<table><tr><th>Month</th><th class="num">OD</th><th class="num">Billed</th>'
              + '<th class="num">Paid</th><th class="num">Less</th><th class="num">Balance</th></tr>';
            d.months.forEach(function (m) {
              html += '<tr><td>' + esc(m.label) + '</td><td class="num">' + m.odText
                + '</td><td class="num">' + m.billedText + '</td><td class="num">' + m.paidText
                + '</td><td class="num">' + m.writtenOffText
                + '</td><td class="num">' + m.balanceText + '</td></tr>';
            });
            html += '</table>';
          }

          html += '<h2 style="text-align:left;margin:18px 0 8px">' + esc(d.paymentsTitle) + '</h2>';
          html += '<table><tr><th>Date</th><th>Type</th><th>Remark</th><th class="num">Amount</th></tr>';
          (d.payments || []).forEach(function (p) {
            html += '<tr><td>' + esc(p.date) + '</td><td>' + esc(p.typeLabel) + '</td><td>' + esc(p.note)
              + '</td><td class="num">' + p.amountText + '</td></tr>';
          });
          html += '</table>';
        }

        html += '</body></html>';

        var w = window.open('', '_blank');
        if (!w) {
          MessageBox.error("Please allow pop-ups for this site to print");
          return;
        }
        w.document.write(html);
        w.document.close();
        w.focus();
        w.onload = function () { w.print(); };
      },
    });
  }
);
