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

    // Kept in step with DailyKhata.controller.js, which owns the entry forms.
    // machine_expense is deliberately absent: those rows live in the machine
    // expense data, not the day book, so searching for one here finds nothing.
    var CATEGORIES = {
      credit: [
        { key: "client_payment", label: "Payment by Client" },
        { key: "thaktha_bhara", label: "Payment Thaktha Bhara" },
        { key: "other", label: "Others" },
      ],
      debit: [
        { key: "churi", label: "Churi" },
        { key: "buff_paper", label: "Buff Paper" },
        { key: "mobil", label: "Mobil" },
        { key: "bhussi", label: "Bhussi" },
        { key: "v_belt", label: "V-Belt" },
        { key: "tamba", label: "Tamba" },
        { key: "labour_payment", label: "Payment to Labour" },
        { key: "other", label: "Others" },
      ],
      writeoff: [{ key: "client_writeoff", label: "Write off / Less" }],
    };

    var LABELS = {};
    Object.keys(CATEGORIES).forEach(function (sKey) {
      CATEGORIES[sKey].forEach(function (c) {
        LABELS[c.key] = c.label;
      });
    });

    var NUMERIC_SORT_KEYS = ["amount", "score"];

    function money(n) {
      return (parseFloat(n) || 0).toLocaleString("en-IN");
    }

    function toIsoDate(oDate) {
      return oDate.getFullYear() + "-" +
        ("0" + (oDate.getMonth() + 1)).slice(-2) + "-" +
        ("0" + oDate.getDate()).slice(-2);
    }

    // dd-MM-yyyy, matching how dates are shown everywhere else on screen.
    function displayDate(sIso) {
      var a = String(sIso || "").split("-");
      return a.length === 3 ? a[2] + "-" + a[1] + "-" + a[0] : sIso;
    }

    return Controller.extend("Hisab.Hisab.controller.ExpenseSearch", {
      onInit: function () {
        this.oRouter = sap.ui.core.UIComponent.getRouterFor(this);
        this.http = "http://";
        this.uri = this.http + this.getHost();
        this.oRouter
          .getRoute("ExpenseSearch")
          .attachPatternMatched(this._handleRouteMatched, this);
      },

      _handleRouteMatched: function () {
        // Opens on the current month, the range asked for most often, and the
        // search is not run until the button is pressed.
        if (!this.byId("idFrom").getValue()) {
          var oNow = new Date();
          this.byId("idFrom").setValue(
            toIsoDate(new Date(oNow.getFullYear(), oNow.getMonth(), 1))
          );
          this.byId("idTo").setValue(toIsoDate(oNow));
        }
        this._buildCategoryList();
      },

      onpressBack: function () {
        this.oRouter.navTo("DailyKhata");
      },

      // The category list follows the chosen type, so a debit search is never
      // offered a credit-only category that could only ever return nothing.
      _buildCategoryList: function () {
        var sDirection = this.byId("idDirection").getSelectedKey() || "debit";
        var aItems = [{ key: "", label: "All categories" }];
        if (CATEGORIES[sDirection]) {
          aItems = aItems.concat(CATEGORIES[sDirection]);
        } else {
          // "Everything" - offer every category, each one still unique.
          var seen = {};
          Object.keys(CATEGORIES).forEach(function (sKey) {
            CATEGORIES[sKey].forEach(function (c) {
              if (!seen[c.key]) {
                seen[c.key] = true;
                aItems.push(c);
              }
            });
          });
        }

        var sPrevious = this.byId("idCategory").getSelectedKey();
        this.getView().setModel(new JSONModel({ items: aItems }), "catModel");
        // Keep the chosen category if the new type still offers it, so changing
        // type does not quietly widen a search that was already narrowed.
        var bStillThere = aItems.some(function (c) { return c.key === sPrevious; });
        this.byId("idCategory").setSelectedKey(bStillThere ? sPrevious : "");
      },

      onDirectionChange: function () {
        this._buildCategoryList();
      },

      onSearch: function () {
        var that = this;
        var sFrom = this.byId("idFrom").getValue();
        var sTo = this.byId("idTo").getValue();
        if (!sFrom || !sTo) {
          MessageBox.error("Pick a From and a To date");
          return;
        }
        if (sFrom > sTo) {
          MessageBox.error("The From date cannot be later than the To date");
          return;
        }

        sap.ui.core.BusyIndicator.show(0);
        $.ajax({
          url: this.uri,
          type: "POST",
          data: {
            method: "searchKhataEntries",
            data: JSON.stringify({
              fromDate: sFrom,
              toDate: sTo,
              text: this.byId("idText").getValue(),
              direction: this.byId("idDirection").getSelectedKey(),
              category: this.byId("idCategory").getSelectedKey(),
              exact: this.byId("idExact").getSelected() ? 1 : 0,
            }),
          },
          dataType: "json",
          success: function (res) {
            sap.ui.core.BusyIndicator.hide();
            if (!res || res.status !== "success") {
              MessageBox.error((res && res.error) || "Could not search the day book");
              return;
            }
            that._setResultModel(res);
          },
          error: function (request) {
            sap.ui.core.BusyIndicator.hide();
            MessageBox.error("Could not search the day book: " + request.responseText);
          },
        });
      },

      _setResultModel: function (res) {
        res.rows = (res.rows || []).map(function (r) {
          r.dateText = displayDate(r.date);
          r.categoryLabel = LABELS[r.category] || r.category;
          r.amountText = money(r.amount);
          // The name an entry is filed against is part of what it was, so it
          // reads alongside the remark rather than being dropped.
          var sWho = r.client || r.labour || "";
          r.details = sWho
            ? sWho + (r.note ? " - " + r.note : "")
            : (r.note || "");
          r.highlight = r.direction === "credit"
            ? "Success"
            : (r.direction === "writeoff" ? "Warning" : "None");
          // Said in words, not just by position in the list, because this
          // gets printed and read away from the screen.
          if (r.score >= 0.999) {
            r.matchText = "Exact";
            r.matchState = "Success";
          } else if (r.score >= 0.88) {
            r.matchText = "Close";
            r.matchState = "None";
          } else {
            r.matchText = "Loose";
            r.matchState = "Warning";
          }
          return r;
        });

        res.byCategory = (res.byCategory || []).map(function (c) {
          c.categoryLabel = LABELS[c.category] || c.category;
          c.totalText = money(c.total);
          return c;
        });
        // One category is no breakdown, it just restates the total.
        res.hasCategories = res.byCategory.length > 1;

        res.searched = true;
        res.countText = String(res.count);
        res.totalText = money(res.total);
        res.truncatedText = "first " + res.rows.length + " of " + res.count;

        var oModel = new JSONModel(res);
        oModel.setSizeLimit(2000);
        this.getView().setModel(oModel, "resultModel");

        this.byId("idRowTitle").setText(
          res.count === 0
            ? "No entries found"
            : "Entries (" + res.count + ")  -  Total " + res.totalText
        );
        // A new model means a new binding, so the chosen order has to be put
        // back on it or searching again would silently reset the sort.
        this._applySorter();
      },

      onSort: function () {
        var that = this;
        if (this._pSort) {
          this._pSort.then(function (oDialog) {
            oDialog.open();
          });
          return;
        }
        this._pSort = Fragment.load({
          id: this.getView().getId(),
          name: "Hisab.Hisab.fragments.KhataSearchSort",
          controller: this,
        }).then(function (oDialog) {
          that.getView().addDependent(oDialog);
          oDialog.open();
          return oDialog;
        });
      },

      onSortConfirm: function (oEvent) {
        var oItem = oEvent.getParameter("sortItem");
        if (!oItem) {
          return;
        }
        this._sSortKey = oItem.getKey();
        this._bSortDesc = oEvent.getParameter("sortDescending");
        this._applySorter();
      },

      _applySorter: function () {
        if (!this._sSortKey) {
          return;
        }
        var oBinding = this.byId("idRowTable").getBinding("items");
        if (!oBinding) {
          return;
        }
        var oSorter = new Sorter(this._sSortKey, this._bSortDesc);
        if (NUMERIC_SORT_KEYS.indexOf(this._sSortKey) > -1) {
          oSorter.fnCompare = function (a, b) {
            return (parseFloat(a) || 0) - (parseFloat(b) || 0);
          };
        }
        oBinding.sort(oSorter);
      },

      // A day-book row can only be changed on the day it belongs to, so this
      // hands the date to Daily Khata rather than trying to edit it here.
      onOpenDay: function (oEvent) {
        var oRow = oEvent.getSource().getBindingContext("resultModel").getObject();
        this.oRouter.navTo("DailyKhata", { query: { date: oRow.date } });
      },

      onPrint: function () {
        var oModel = this.getView().getModel("resultModel");
        if (!oModel) {
          MessageBox.information("Run a search first");
          return;
        }
        var d = oModel.getData();

        var esc = function (t) {
          return String(t == null ? "" : t)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        };
        var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Expenses</title>';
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

        html += '<h1>Expenses</h1>';
        var sWhat = this.byId("idText").getValue();
        html += '<h2>' + esc(displayDate(d.fromDate)) + '  to  ' + esc(displayDate(d.toDate));
        if (sWhat) {
          html += '  -  matching "' + esc(sWhat) + '"';
        }
        html += '</h2>';

        if (d.hasCategories) {
          html += '<table><tr><th>Category</th><th class="num">Entries</th><th class="num">Total</th></tr>';
          d.byCategory.forEach(function (c) {
            html += '<tr><td>' + esc(c.categoryLabel) + '</td><td class="num">' + c.count
              + '</td><td class="num">' + c.totalText + '</td></tr>';
          });
          html += '<tr class="total"><td>Total</td><td class="num">' + d.count
            + '</td><td class="num">' + d.totalText + '</td></tr>';
          html += '</table>';
        }

        html += '<table><tr><th>Date</th><th>Category</th><th>Remark</th>';
        if (d.fuzzy) {
          html += '<th>Match</th>';
        }
        html += '<th class="num">Amount</th></tr>';
        d.rows.forEach(function (r) {
          html += '<tr><td>' + esc(r.dateText) + '</td><td>' + esc(r.categoryLabel)
            + '</td><td>' + esc(r.details) + '</td>';
          if (d.fuzzy) {
            html += '<td>' + esc(r.matchText) + '</td>';
          }
          html += '<td class="num">' + r.amountText + '</td></tr>';
        });
        html += '<tr class="total"><td colspan="' + (d.fuzzy ? 4 : 3) + '">Total</td>'
          + '<td class="num">' + d.totalText + '</td></tr>';
        html += '</table>';

        if (d.fuzzy) {
          html += '<p style="font-size:12px;color:#6a6d70">Spelling was matched loosely. '
            + 'Rows marked Close or Loose are near matches, not certain ones.</p>';
        }

        if (d.truncated) {
          html += '<p style="font-size:12px;color:#6a6d70">Showing the most recent '
            + d.rows.length + ' of ' + d.count + ' entries. Narrow the dates to see the rest.</p>';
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
